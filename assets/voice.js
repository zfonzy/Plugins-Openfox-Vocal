;(function () {
  'use strict'

  const runtime = window.OpenFoxVoiceRuntime
  if (!runtime) throw new Error('OpenFox Voice runtime missing')

  const params = new URLSearchParams(window.location.search)
  const config = {
    sessionId: params.get('session') || '',
    service: (params.get('service') || 'http://127.0.0.1:8791').replace(/\/+$/, ''),
    language: params.get('language') || 'fr',
    voice: params.get('voice') || 'piper-siwis',
    speed: Number(params.get('speed') || '1.1') || 1.1,
    readReplies: params.get('read') !== '0',
    readCode: params.get('readcode') === '1',
    hotkey: params.get('hotkey') || 'ctrl+shift+space',
    silenceMs: Number(params.get('silence') || '450') || 450,
    maxSeconds: Number(params.get('maxseconds') || '300') || 300,
    sensitivity: Number(params.get('sens') || '1') || 1,
    inputDevice: params.get('mic') || '',
    sttEnabled: params.get('stt') !== '0',
    ttsEnabled: params.get('tts') !== '0',
    pluginEnabled: params.get('plugin') !== '0',
  }
  const TOKEN = params.get('token') || readStoredToken()
  const PLUGIN_ID = 'openfox-voice'
  const TARGET_RATE = runtime.STT_SAMPLE_RATE

  function readStoredToken() {
    try {
      return window.localStorage.getItem('openfox_token') || ''
    } catch (_) {
      return ''
    }
  }
  const els = {
    mic: document.getElementById('mic'),
    speaker: document.getElementById('speaker'),
    power: document.getElementById('power'),
    voiceSelect: document.getElementById('voice-select'),
    status: document.getElementById('status'),
    transcript: document.getElementById('transcript'),
    level: document.getElementById('level'),
    lock: document.getElementById('mic-lock'),
    timer: document.getElementById('timer'),
    timerValue: document.getElementById('timer-value'),
    waveMic: document.getElementById('wave-mic'),
    waveTts: document.getElementById('wave-tts'),
  }
  const state = {
    stream: null,
    context: null,
    source: null,
    captureNode: null,
    noiseNode: null,
    captureSink: null,
    analyser: null,
    detector: null,
    queue: null,
    speaking: false,
    captureRequested: false,
    capturing: false,
    captureHasUserSignal: false,
    captureUserAccepted: false,
    recognitionStandby: false,
    busy: false,
    micOpen: true,
    recognitionEpoch: 0,
    interactionEpoch: 0,
    utteranceSequence: 0,
    replyCursor: 0,
    replyInitialized: false,
    replyQueue: [],
    replyDraining: false,
    replyDrainResolve: null,
    replyPollBusy: false,
    lastSpokenMessageId: '',
    summaryPlayed: false,
    lastSubmitAt: 0,
    lastQuestionAt: 0,
    sessionReplyMessageId: '',
    lastUserMessageId: '',
    speechEpoch: 0,
    playbackSource: null,
    playbackGain: null,
    events: [],
    serviceDown: false,
    timerHandle: null,
    replyTimer: null,
    listenTimer: null,
    disposed: false,
  }
  let audioContext = null
  let waveformFrame = 0
  let waveformObserver = null
  const waveLevels = { mic: [], tts: [] }

  function trace(label) {
    state.events.push(`${new Date().toISOString().slice(11, 23)} ${label}`)
    while (state.events.length > 80) state.events.shift()
  }

  function setStatus(text, isError) {
    els.status.textContent = text
    els.status.classList.toggle('error', Boolean(isError))
    els.status.title = text
  }

  function headers(extra) {
    const result = Object.assign({}, extra || {})
    if (TOKEN) result['x-session-token'] = TOKEN
    return result
  }

  async function api(path, init) {
    const options = Object.assign({}, init || {})
    options.headers = headers(options.headers)
    return fetch(path, options)
  }

  async function rpc(method, params) {
    const response = await api(`/api/plugins/${PLUGIN_ID}/rpc/${encodeURIComponent(method)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ params: params || {} }),
    })
    if (!response.ok) throw new Error(`RPC ${method}: HTTP ${response.status}`)
    const payload = await response.json()
    return payload.result
  }

  function recognitionBlocked() {
    return !state.captureRequested || !config.sttEnabled || !config.pluginEnabled || state.serviceDown
  }

  function speaking() {
    return state.speaking || Boolean(state.queue && state.queue.pending > 0)
  }

  function syncDetectorPlayback() {
    if (state.detector) state.detector.setPlaybackActive(speaking())
  }

  function renderControls() {
    const listening = !recognitionBlocked()
    els.mic.setAttribute('aria-pressed', String(listening))
    els.mic.disabled = !config.pluginEnabled || state.serviceDown
    els.mic.title = listening ? 'Micro actif — cliquer pour couper' : 'Micro coupé — cliquer pour activer'
    els.speaker.dataset.off = config.ttsEnabled ? '0' : '1'
    els.speaker.disabled = !config.pluginEnabled || state.serviceDown
    els.speaker.title = config.ttsEnabled ? 'Voix active — cliquer pour couper' : 'Voix coupée — cliquer pour activer'
    els.power.dataset.off = config.pluginEnabled ? '0' : '1'
    els.power.title = config.pluginEnabled ? 'Arrêter le plugin' : 'Relancer le plugin'
    els.voiceSelect.disabled = !config.pluginEnabled || state.serviceDown
    els.lock.hidden = state.micOpen
  }

  function setMicOpen(open) {
    state.micOpen = open
    if (state.stream) {
      for (const track of state.stream.getAudioTracks()) track.enabled = open
    }
    if (state.captureNode) {
      state.captureNode.port.postMessage({ type: 'enabled', value: open && !recognitionBlocked() })
    }
    renderControls()
  }

  function notifyTurn(event) {
    void rpc('voice.turn', { event }).catch(() => undefined)
  }

  function unlockAudio() {
    try {
      if (!audioContext) {
        const Context = window.AudioContext || window.webkitAudioContext
        audioContext = new Context({ latencyHint: 'interactive' })
      }
      state.context = audioContext
      if (audioContext.state === 'suspended') void audioContext.resume()
      return audioContext
    } catch (error) {
      trace(`audio-context-error:${error}`)
      return null
    }
  }

  function audioConstraints() {
    const constraints = {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    }
    if (config.inputDevice) constraints.deviceId = { exact: config.inputDevice }
    return constraints
  }

  async function startCapture() {
    if (state.stream || recognitionBlocked()) return
    const context = unlockAudio()
    if (!context || !context.audioWorklet) {
      setStatus('AudioWorklet indisponible dans ce navigateur', true)
      return
    }
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() })
      const source = context.createMediaStreamSource(state.stream)
      let input = source
      if (context.sampleRate === 48000) {
        try {
          const { loadRnnoise, RnnoiseWorkletNode } = await import('./rnnoise.js')
          const wasmBinary = await loadRnnoise({ url: 'rnnoise.wasm', simdUrl: 'rnnoise_simd.wasm' })
          await context.audioWorklet.addModule('rnnoise-worklet.js')
          const noiseNode = new RnnoiseWorkletNode(context, { maxChannels: 1, wasmBinary })
          source.connect(noiseNode)
          input = noiseNode
          state.noiseNode = noiseNode
          trace('rnnoise-started')
        } catch (error) {
          trace(`rnnoise-unavailable:${error}`)
          if (state.noiseNode) state.noiseNode.destroy()
          state.noiseNode = null
          input = source
        }
      }
      await context.audioWorklet.addModule('voice-worklet.js')
      const node = new AudioWorkletNode(context, 'openfox-voice-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
      })
      const captureSink = context.createGain()
      captureSink.gain.value = 0
      state.source = source
      state.captureNode = node
      state.captureSink = captureSink
      state.detector = new runtime.SpeechDetector({
        sampleRate: context.sampleRate,
        silenceMs: config.silenceMs,
        maxSeconds: config.maxSeconds,
        sensitivity: config.sensitivity,
        minSpeechMs: 180,
        preRollMs: 300,
      })
      node.port.onmessage = (event) => onAudioFrame(event.data)
      input.connect(node)
      node.connect(captureSink)
      captureSink.connect(context.destination)
      setMicOpen(true)
      syncDetectorPlayback()
      setStatus(speaking() ? 'Voix… parlez pour interrompre' : 'Parlez quand vous voulez')
      trace('capture-started')
    } catch (error) {
      trace(`capture-error:${error}`)
      stopCapture()
      setStatus('Micro refusé ou audio indisponible', true)
    }
  }

  function resetInteraction() {
    state.interactionEpoch += 1
    state.recognitionEpoch += 1
    state.busy = false
    state.capturing = false
    state.captureHasUserSignal = false
    state.captureUserAccepted = false
    if (state.replyTimer) clearTimeout(state.replyTimer)
    state.replyTimer = null
    if (state.detector) state.detector.reset()
  }

  function stopCapture() {
    resetInteraction()
    if (state.captureNode) {
      state.captureNode.port.onmessage = null
      state.captureNode.disconnect()
    }
    if (state.noiseNode) state.noiseNode.destroy()
    if (state.captureSink) state.captureSink.disconnect()
    if (state.source) state.source.disconnect()
    if (state.stream) {
      for (const track of state.stream.getTracks()) track.stop()
    }
    state.captureNode = null
    state.noiseNode = null
    state.captureSink = null
    state.source = null
    state.stream = null
    state.detector = null
    state.micOpen = false
    waveLevels.mic = []
    paintWave(els.waveMic, 'mic', false)
    stopTimer()
    renderControls()
  }

  async function setCaptureRequested(requested) {
    state.captureRequested = requested && config.sttEnabled && config.pluginEnabled && !state.serviceDown
    renderControls()
    if (!state.captureRequested) {
      stopCapture()
      setStatus('Micro coupé')
      return
    }
    await startCapture()
  }

  function onAudioFrame(frame) {
    if (!frame || frame.type !== 'audio' || !state.detector || recognitionBlocked()) return
    updateLevel(frame.rawRms || frame.rms || 0)
    if (state.busy || !state.micOpen || state.recognitionStandby) return
    const userFrame = runtime.isUserAudioFrame(frame, speaking())
    if (state.detector.capturing && userFrame) state.captureHasUserSignal = true
    const result = state.detector.process({
      samples: frame.samples,
      rms: frame.rms,
      at: frame.at,
    })
    if (result.started) {
      state.capturing = true
      state.captureHasUserSignal = userFrame
      state.captureUserAccepted = false
      if (speaking() && !userFrame) {
        trace(`playback-echo:onset-ignored:${frame.rms.toFixed(4)}:${frame.rawRms.toFixed(4)}`)
      }
    }
    const acceptedOnset = runtime.shouldAcceptUserOnset({
      resultStarted: result.started,
      capturing: state.capturing,
      userAccepted: state.captureUserAccepted,
      userFrame,
      speaking: speaking(),
    })
    if (acceptedOnset) {
      state.captureUserAccepted = true
      state.captureHasUserSignal = true
      state.capturing = true
      state.recognitionEpoch += 1
      const epoch = state.recognitionEpoch
      trace(`interrupt-detail:user:${frame.rms.toFixed(4)}:${frame.rawRms.toFixed(4)}:${frame.correlation ?? 0}:${frame.residualRatio ?? 1}:${frame.referenceActive === true}`)
      state.replyQueue = []
      state.summaryPlayed = true
      interruptSpeech('user')
      setMicOpen(true)
      setStatus('Je vous écoute…')
      startTimer()
      trace(`user-onset:${epoch}`)
      return
    }
    if (result.discarded) {
      state.capturing = false
      state.captureHasUserSignal = false
      state.captureUserAccepted = false
      stopTimer()
      if (config.sttEnabled) syncDetectorPlayback()
      return
    }
    if (result.completed) {
      state.capturing = false
      stopTimer()
      if (runtime.shouldRejectEchoUtterance(result.completed !== null, state.captureHasUserSignal, speaking())) {
        state.captureHasUserSignal = false
        state.captureUserAccepted = false
        state.detector.reset()
        trace('playback-echo:utterance-ignored')
        syncDetectorPlayback()
        return
      }
      state.captureHasUserSignal = false
      state.captureUserAccepted = false
      const epoch = ++state.recognitionEpoch
      setMicOpen(false)
      void transcribe(result.completed, epoch)
    }
  }

  function updateLevel(level) {
    const value = Number(level) || 0
    els.level.textContent = value.toFixed(3)
    pushWaveLevel('mic', value)
  }

  function layoutHalf(element) {
    if (!element) return 0
    const width = Math.max(0, element.clientWidth)
    const count = Math.max(4, Math.floor((width + 2) / 5))
    if (element.childElementCount !== count) {
      const bars = Array.from({ length: count }, () => document.createElement('span'))
      element.replaceChildren(...bars)
    }
    return count
  }

  function paintWave(element, key, live) {
    if (!element) return
    const count = layoutHalf(element)
    const values = waveLevels[key]
    while (values.length < count) values.unshift(0)
    while (values.length > count) values.shift()
    element.classList.toggle('live', Boolean(live))
    for (let index = 0; index < element.children.length; index += 1) {
      const value = values[index] || 0
      element.children[index].style.height = `${Math.max(3, Math.round(3 + value * 21))}px`
    }
  }

  function pushWaveLevel(key, level) {
    const element = key === 'mic' ? els.waveMic : els.waveTts
    const count = layoutHalf(element)
    const value = Number(level) || 0
    waveLevels[key].push(Math.min(1, Math.max(0, value) * 7))
    while (waveLevels[key].length > count) waveLevels[key].shift()
    paintWave(element, key, value > 0.008)
  }

  function layoutWaveform() {
    paintWave(els.waveMic, 'mic', els.waveMic && els.waveMic.classList.contains('live'))
    paintWave(els.waveTts, 'tts', els.waveTts && els.waveTts.classList.contains('live'))
  }

  function startTimer() {
    const startedAt = performance.now()
    els.timer.hidden = false
    if (state.timerHandle) clearInterval(state.timerHandle)
    state.timerHandle = setInterval(() => {
      const seconds = Math.floor((performance.now() - startedAt) / 1000)
      els.timerValue.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
    }, 200)
  }

  function stopTimer() {
    if (state.timerHandle) clearInterval(state.timerHandle)
    state.timerHandle = null
    els.timer.hidden = true
  }

  async function transcribe(samples, epoch) {
    if (epoch !== state.recognitionEpoch || recognitionBlocked()) return
    const interaction = state.interactionEpoch
    state.busy = true
    setStatus('Transcription…')
    const form = new FormData()
    form.append('audio', runtime.audioForStt(samples, state.context ? state.context.sampleRate : TARGET_RATE), 'utterance.wav')
    try {
      const response = await fetch(runtime.sttRequestUrl(config.service, config.language), {
        method: 'POST',
        body: form,
      })
      if (!response.ok) throw new Error(`STT HTTP ${response.status}`)
      const payload = await response.json()
      if (epoch !== state.recognitionEpoch || interaction !== state.interactionEpoch || recognitionBlocked()) return
      const decision = runtime.classifyUtterance(String(payload.text || ''))
      trace(`stt:${decision.action}:${decision.text.slice(0, 60)}`)
      if (decision.action === 'ignore') {
        trace(`stt-ignored:${String(payload.text || '').slice(0, 80)}`)
        setMicOpen(false)
        resumeListening(1200)
        return
      }
      if (decision.action === 'stop') {
        await stopVoiceOnly()
        setStatus('Lecture coupée · je vous écoute')
        return
      }
      await submitUtterance(decision.text, interaction)
    } catch (error) {
      if (epoch !== state.recognitionEpoch || interaction !== state.interactionEpoch) return
      trace(`stt-error:${error}`)
      setStatus('Transcription indisponible', true)
      resumeListening()
    } finally {
      if (epoch === state.recognitionEpoch && interaction === state.interactionEpoch) state.busy = false
    }
  }

  async function submitUtterance(text, interaction = state.interactionEpoch) {
    if (interaction !== state.interactionEpoch) return
    state.busy = true
    state.summaryPlayed = false
    state.replyQueue = []
    const utteranceId = `voice-${Date.now()}-${++state.utteranceSequence}`
    clearTranscript()
    setMicOpen(true)
    setStatus('Envoi…')
    try {
      const accepted = await rpc('voice.submit', {
        text,
        utteranceId,
        sessionId: config.sessionId,
        submittedAt: Date.now(),
      })
      if (interaction !== state.interactionEpoch) return
      if (!accepted || !accepted.ok) throw new Error(accepted && accepted.error ? accepted.error : 'send rejected')
      await sendThroughComposer(String(accepted.text || text))
      if (interaction !== state.interactionEpoch) return
      state.lastSubmitAt = Date.now()
      state.lastQuestionAt = state.lastSubmitAt
      state.sessionReplyMessageId = ''
      await rpc('voice.resumeReplies', { sessionId: config.sessionId, at: state.lastSubmitAt })
      if (interaction !== state.interactionEpoch) return
      resetInteraction()
      notifyTurn('capture')
      setMicOpen(!recognitionBlocked())
      syncDetectorPlayback()
      setStatus('Message envoyé · réponse en cours')
      scheduleReplyWatchdog()
      void pollReplies()
    } catch (error) {
      if (interaction !== state.interactionEpoch) return
      trace(`submit-error:${error}`)
      setStatus('Envoi impossible', true)
      resumeListening()
    } finally {
      if (interaction === state.interactionEpoch) state.busy = false
    }
  }

  function clearTranscript() {
    els.transcript.hidden = true
    els.transcript.textContent = ''
    els.transcript.removeAttribute('title')
  }

  function composerDocument() {
    try {
      if (window.parent && window.parent !== window) return window.parent.document
    } catch (_) {}
    return document
  }

  function setNativeValue(element, value) {
    const view = element.ownerDocument.defaultView || window
    const prototype = element.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value')
    if (descriptor && descriptor.set) descriptor.set.call(element, value)
    else element.value = value
  }

  async function sendThroughComposer(text) {
    const doc = composerDocument()
    const textarea = doc.getElementById('openfox-chat-textarea') || doc.querySelector('[data-testid="chat-input-textarea"]')
    const send = doc.querySelector('[data-testid="chat-send-button"]')
    if (!textarea || !send) throw new Error('composer OpenFox indisponible')
    const view = doc.defaultView || window
    setNativeValue(textarea, text)
    textarea.dispatchEvent(new view.Event('input', { bubbles: true }))
    textarea.dispatchEvent(new view.Event('change', { bubbles: true }))
    await new Promise((resolve) => view.requestAnimationFrame(() => view.requestAnimationFrame(resolve)))
    if (send.disabled) throw new Error('bouton Envoyer indisponible')
    send.click()
  }

  function scheduleReplyWatchdog() {
    if (state.replyTimer) clearTimeout(state.replyTimer)
    state.replyTimer = setTimeout(() => {
      setStatus('Pas de réponse · je réécoute')
      resumeListening()
    }, 120000)
  }

  function resumeListening(delayMs = 0) {
    resetInteraction()
    if (state.listenTimer) clearTimeout(state.listenTimer)
    state.listenTimer = null
    const resume = () => {
      state.listenTimer = null
      setMicOpen(!recognitionBlocked())
      syncDetectorPlayback()
      if (!recognitionBlocked()) {
        if (!state.stream) void startCapture()
        setStatus(speaking() ? 'Voix… parlez pour interrompre' : 'Parlez quand vous voulez')
      }
    }
    if (delayMs > 0) state.listenTimer = setTimeout(resume, delayMs)
    else resume()
  }

  function initializeQueue() {
    if (state.queue) return state.queue
    state.queue = new runtime.SpeechQueue({
      lookahead: 3,
      gapMs: 60,
      prepare: prepareSentence,
      play: playPrepared,
      onEvent: onPlaybackEvent,
    })
    return state.queue
  }

  async function prepareSentence(text, signal) {
    const response = await fetch(`${config.service}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text,
        voice: config.voice,
        speed: config.speed,
        format: 'plain',
      }),
      signal,
    })
    if (!response.ok) throw new Error(`TTS HTTP ${response.status}`)
    const blob = await response.blob()
    const context = unlockAudio()
    if (!context) throw new Error('AudioContext indisponible')
    const buffer = await context.decodeAudioData(await blob.arrayBuffer())
    return { id: `tts-${Date.now()}-${Math.random().toString(36).slice(2)}`, text, buffer }
  }

  function playPrepared(_text, prepared, signal) {
    return new Promise((resolve) => {
      const context = unlockAudio()
      if (!context) {
        resolve('failed')
        return
      }
      let settled = false
      const source = context.createBufferSource()
      const gain = context.createGain()
      const analyser = context.createAnalyser()
      analyser.fftSize = 512
      gain.gain.value = config.ttsEnabled ? 1 : 0
      source.buffer = prepared.buffer
      source.connect(gain)
      gain.connect(analyser)
      analyser.connect(context.destination)
      state.playbackSource = source
      state.playbackGain = gain
      state.analyser = analyser
      if (state.captureNode) {
        const referenceSamples = prepared.buffer.getChannelData(0).slice()
        state.captureNode.port.postMessage({
          type: 'reference',
          id: prepared.id,
          samples: referenceSamples,
          sampleRate: prepared.buffer.sampleRate,
          startTime: context.currentTime,
          offset: 0,
        }, [referenceSamples.buffer])
      }
      startWaveform()
      const finish = (reason) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', abort)
        source.onended = null
        try { source.stop() } catch (_) {}
        source.disconnect()
        gain.disconnect()
        analyser.disconnect()
        if (state.playbackSource === source) state.playbackSource = null
        if (state.playbackGain === gain) state.playbackGain = null
        if (state.captureNode) state.captureNode.port.postMessage({ type: 'clear-reference', id: prepared.id })
        state.analyser = null
        stopWaveform()
        resolve(reason)
      }
      const abort = () => finish('stopped')
      signal.addEventListener('abort', abort, { once: true })
      source.onended = () => finish(signal.aborted ? 'stopped' : 'ended')
      if (context.state === 'suspended') {
        void context.resume().then(() => source.start()).catch(() => finish('failed'))
      } else {
        source.start()
      }
    })
  }

  function onPlaybackEvent(event) {
    trace(`playback:${event.type}:${event.text ? String(event.text).slice(0, 40) : ''}`)
    if (event.type === 'play-start') {
      const wasSpeaking = state.speaking
      state.speaking = true
      state.recognitionStandby = true
      state.capturing = false
      state.captureHasUserSignal = false
      state.captureUserAccepted = false
      if (state.detector) state.detector.reset()
      syncDetectorPlayback()
      if (!wasSpeaking) notifyTurn('speak')
      setStatus('Voix… micro en veille')
      return
    }
    if (event.type === 'prepare-failed' || event.type === 'play-failed') {
      setStatus('Une phrase n’a pas pu être lue', true)
      return
    }
    if (event.type === 'gap') {
      trace(`playback-gap:${event.ms}ms`)
      return
    }
    if (event.type === 'idle') {
      const wasSpeaking = state.speaking
      state.speaking = false
      state.recognitionStandby = false
      if (state.replyDrainResolve) {
        const resolve = state.replyDrainResolve
        state.replyDrainResolve = null
        resolve()
      } else {
        void drainReplyQueue()
      }
      if (state.captureNode) state.captureNode.port.postMessage({ type: 'clear-reference' })
      syncDetectorPlayback()
      if (wasSpeaking) notifyTurn('speak-end')
      if (!state.busy && !recognitionBlocked()) {
        setMicOpen(true)
        setStatus('Parlez quand vous voulez')
      } else if (!state.busy) {
        setStatus(config.sttEnabled ? 'Micro coupé' : 'Prêt')
      }
    }
  }

  function interruptSpeech(reason) {
    trace(`interrupt-call:${reason}:${state.speaking}:${state.queue ? state.queue.pending : 0}:${state.replyQueue.length}`)
    state.recognitionStandby = false
    state.speechEpoch += 1
    state.replyQueue = []
    state.summaryPlayed = true
    if (state.playbackGain) state.playbackGain.gain.value = 0
    if (state.queue) state.queue.cancel(reason)
    state.speaking = false
    if (state.replyDrainResolve) {
      const resolve = state.replyDrainResolve
      state.replyDrainResolve = null
      resolve()
    }
    if (state.playbackSource) {
      try { state.playbackSource.stop() } catch (_) {}
    }
    if (state.captureNode) state.captureNode.port.postMessage({ type: 'clear-reference' })
    syncDetectorPlayback()
    notifyTurn('stop')
  }

  async function stopVoiceOnly() {
    state.replyQueue = []
    state.replyCursor = 0
    state.replyInitialized = false
    state.lastSpokenMessageId = ''
    state.sessionReplyMessageId = ''
    interruptSpeech('stop')
    await rpc('voice.stop', { sessionId: config.sessionId }).catch(() => undefined)
    resetInteraction()
    setMicOpen(!recognitionBlocked())
    syncDetectorPlayback()
    notifyTurn('speak-end')
  }

  async function speakReply(reply) {
    if (!config.readReplies || !config.ttsEnabled || !config.pluginEnabled || state.summaryPlayed) return false
    if (state.lastSpokenMessageId === reply.messageId) return true
    trace(`reply-speak:${reply.messageId}`)
    const epoch = state.speechEpoch
    try {
      const prepared = await rpc('voice.prepareSpeech', { text: reply.text, readCode: config.readCode })
      if (epoch !== state.speechEpoch) return false
      const text = String(prepared && prepared.text || '').trim()
      if (!text) return false
      const sentences = runtime.splitSentences(text)
      if (!sentences.length) return false
      state.lastSpokenMessageId = reply.messageId
      state.summaryPlayed = true
      state.replyQueue = []
      if (state.replyTimer) clearTimeout(state.replyTimer)
      state.replyTimer = null
      await rpc('voice.recordSpoken', { text, messageId: reply.messageId })
      if (epoch !== state.speechEpoch) return false
      initializeQueue().enqueueMany(sentences)
      syncDetectorPlayback()
      return true
    } catch (error) {
      if (epoch !== state.speechEpoch) return false
      state.lastSpokenMessageId = ''
      trace(`reply-error:${error}`)
      setStatus('Lecture indisponible', true)
      return false
    }
  }

  async function drainReplyQueue() {
    if (state.replyDraining) return
    state.replyDraining = true
    trace('reply-drain:start')
    try {
      while (state.replyQueue.length > 0 && !state.disposed) {
        const reply = state.replyQueue[0]
        const started = await speakReply(reply)
        state.replyQueue.shift()
        state.replyCursor = Math.max(state.replyCursor, Number(reply.id || 0))
        trace(`reply-drain:${reply.messageId}:${started ? 'queued' : 'skipped'}`)
        if (started) await new Promise((resolve) => { state.replyDrainResolve = resolve })
      }
    } finally {
      state.replyDraining = false
      trace('reply-drain:end')
    }
  }

  async function resolveReply(candidate) {
    if (candidate.role && candidate.role !== 'assistant') return null
    const text = typeof candidate.text === 'string' ? candidate.text.trim() : ''
    if (!text) {
      trace(`reply-empty:${candidate.messageId || 'unknown'}`)
      return null
    }
    return Object.assign({}, candidate, { role: 'assistant', text })
  }

  async function pollCompletedSessionReply() {
    if (state.disposed || !config.sessionId || state.busy || state.capturing || speaking()) return
    const interaction = state.interactionEpoch
    try {
      const response = await api(`/api/sessions/${encodeURIComponent(config.sessionId)}?full=true`)
      if (!response.ok || interaction !== state.interactionEpoch) return
      const payload = await response.json()
      const messages = Array.isArray(payload.messages) ? payload.messages : []
      const lastUserIndex = messages.findLastIndex((message) => message && message.role === 'user')
      const lastUser = lastUserIndex >= 0 ? messages[lastUserIndex] : null
      const lastUserId = lastUser && typeof lastUser.id === 'string' ? lastUser.id : ''
      if (lastUserId) {
        if (!state.lastUserMessageId) {
          state.lastUserMessageId = lastUserId
          if (!state.lastQuestionAt && !state.lastSubmitAt) return
        } else if (runtime.isNewUserTurn(state.summaryPlayed, state.lastUserMessageId, lastUserId)) {
          state.lastUserMessageId = lastUserId
          state.summaryPlayed = false
          state.replyQueue = []
          state.sessionReplyMessageId = ''
          trace(`user-turn:new:${lastUserId}`)
        } else if (lastUserId !== state.lastUserMessageId) {
          state.lastUserMessageId = lastUserId
        }
      }
      if (state.summaryPlayed) return
      if (payload.session && payload.session.isRunning === true) return
      const questionAt = state.lastQuestionAt || state.lastSubmitAt
      const turnMessages = lastUserIndex >= 0 ? messages.slice(lastUserIndex + 1) : messages
      const candidate = turnMessages.findLast((message) => {
        if (!message || message.role !== 'assistant' || message.isStreaming === true) return false
        if (message.isComplete === true && message.completeReason && message.completeReason !== 'complete') return false
        const timestamp = typeof message.timestamp === 'number' ? message.timestamp : Date.parse(message.timestamp)
        return lastUserIndex >= 0 || (Number.isFinite(timestamp) && timestamp >= questionAt)
      })
      if (!candidate || !candidate.id || candidate.id === state.sessionReplyMessageId || candidate.id === state.lastSpokenMessageId) return
      const text = typeof candidate.content === 'string' ? candidate.content.trim() : ''
      if (!text) return
      state.sessionReplyMessageId = candidate.id
      trace(`session-reply:${candidate.id}`)
      const accepted = await rpc('voice.stageReply', {
        sessionId: config.sessionId,
        messageId: candidate.id,
        role: 'assistant',
        text,
        streaming: false,
      })
      if (interaction === state.interactionEpoch && accepted && accepted.ok) await pollReplies()
    } catch (error) {
      trace(`session-reply-error:${error}`)
    }
  }

  async function pollReplies() {
    if (state.summaryPlayed || state.replyPollBusy || state.disposed || !config.sessionId || state.busy || state.capturing || speaking()) return
    state.replyPollBusy = true
    const interaction = state.interactionEpoch
    try {
      const result = await rpc('voice.replies', {
        sessionId: config.sessionId,
        since: state.replyCursor,
        initialize: !state.replyInitialized,
      })
      if (interaction !== state.interactionEpoch) return
      state.replyInitialized = true
      const items = Array.isArray(result.items) ? result.items : []
      const candidates = items.filter((item) => !item.sessionId || item.sessionId === config.sessionId)
      trace(`reply-poll:${candidates.length}`)
      for (const candidate of candidates) {
        if (state.replyQueue.some((item) => item.id === candidate.id) || state.replyDraining) break
        const reply = await resolveReply(candidate)
        if (interaction !== state.interactionEpoch) return
        if (!reply) {
          state.replyCursor = Math.max(state.replyCursor, Number(candidate.id || 0))
          continue
        }
        trace(`reply-ready:${reply.messageId}`)
        if (!state.replyQueue.some((item) => item.messageId === reply.messageId) && state.lastSpokenMessageId !== reply.messageId) {
          state.replyQueue.push(reply)
        }
      }
      void drainReplyQueue()
    } catch (error) {
      trace(`reply-poll-error:${error}`)
    } finally {
      state.replyPollBusy = false
    }
  }

  function startWaveform() {
    if (waveformFrame) return
    let lastPaint = 0
    const tick = (time) => {
      if (!state.analyser) {
        waveformFrame = 0
        return
      }
      if (time - lastPaint >= 100) {
        lastPaint = time
        const samples = new Float32Array(state.analyser.fftSize)
        state.analyser.getFloatTimeDomainData(samples)
        let sum = 0
        for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index]
        pushWaveLevel('tts', Math.sqrt(sum / samples.length))
      }
      waveformFrame = requestAnimationFrame(tick)
    }
    waveformFrame = requestAnimationFrame(tick)
  }

  function stopWaveform() {
    if (waveformFrame) cancelAnimationFrame(waveformFrame)
    waveformFrame = 0
    waveLevels.tts = []
    paintWave(els.waveTts, 'tts', false)
  }

  async function toggleRecognition() {
    const next = !config.sttEnabled
    try {
      const toggles = await rpc('voice.setToggle', { target: 'stt', value: next })
      config.sttEnabled = toggles.sttEnabled
      await setCaptureRequested(next)
    } catch (error) {
      setStatus('Basculement micro impossible', true)
    }
  }

  async function toggleSynthesis() {
    const next = !config.ttsEnabled
    try {
      const toggles = await rpc('voice.setToggle', { target: 'tts', value: next })
      config.ttsEnabled = toggles.ttsEnabled
      if (!next) await stopVoiceOnly()
      renderControls()
      setStatus(next ? 'Voix activée' : 'Voix coupée')
    } catch (error) {
      setStatus('Basculement voix impossible', true)
    }
  }

  async function togglePluginPower() {
    const action = config.pluginEnabled ? 'stop' : 'start'
    els.power.disabled = true
    try {
      if (action === 'stop') await stopVoiceOnly()
      const result = await rpc('voice.plugin', { action })
      if (!result.ok) throw new Error(result.output || 'service action failed')
      config.pluginEnabled = action === 'start'
      if (action === 'stop') {
        await setCaptureRequested(false)
        setStatus('Plugin arrêté')
      } else {
        await waitForService()
        config.sttEnabled = true
        await setCaptureRequested(true)
        setStatus('Plugin relancé')
      }
    } catch (error) {
      setStatus('Changement du service impossible', true)
    } finally {
      els.power.disabled = false
      renderControls()
    }
  }

  async function waitForService() {
    const deadline = Date.now() + 45000
    while (Date.now() < deadline) {
      const health = await readHealth()
      if (health.ready) return true
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    return false
  }

  async function readHealth() {
    try {
      const response = await fetch(`${config.service}/health`)
      if (!response.ok) return { up: true, ready: false }
      const health = await response.json()
      return { up: true, ready: Boolean(health.ready) }
    } catch (_) {
      return { up: false, ready: false }
    }
  }

  async function refreshState() {
    try {
      const result = await rpc('voice.state')
      const previousDown = state.serviceDown
      const previousDevice = config.inputDevice
      const previousSensitivity = config.sensitivity
      const previousSilence = config.silenceMs
      const previousMaxSeconds = config.maxSeconds
      const previousStt = config.sttEnabled
      const previousTts = config.ttsEnabled
      const previousPlugin = config.pluginEnabled
      state.serviceDown = result.health && result.health.reachable === false
      config.sttEnabled = Boolean(result.sttEnabled)
      config.ttsEnabled = Boolean(result.ttsEnabled)
      config.pluginEnabled = Boolean(result.pluginEnabled)
      state.captureRequested = config.sttEnabled && config.pluginEnabled && !state.serviceDown
      config.voice = result.settings.voice || config.voice
      config.speed = Number(result.settings.speed) || config.speed
      config.readReplies = Boolean(result.settings.readReplies)
      config.readCode = Boolean(result.settings.readCode)
      config.language = result.settings.language || config.language
      config.inputDevice = result.settings.inputDevice || ''
      config.sensitivity = Number(result.settings.sensitivity) || 1
      config.silenceMs = Number(result.settings.silenceMs) || config.silenceMs
      config.maxSeconds = Number(result.settings.maxSeconds) || config.maxSeconds
      els.voiceSelect.value = config.voice
      const detectorChanged = previousSensitivity !== config.sensitivity ||
        previousSilence !== config.silenceMs || previousMaxSeconds !== config.maxSeconds
      const deviceChanged = previousDevice !== config.inputDevice
      if (deviceChanged || detectorChanged) stopCapture()
      if (!config.ttsEnabled && previousTts) await stopVoiceOnly()
      if (!config.pluginEnabled && previousPlugin) await setCaptureRequested(false)
      renderControls()
      if (state.serviceDown && state.stream) stopCapture()
      if (!recognitionBlocked() && !state.stream && config.sttEnabled) await startCapture()
      if (recognitionBlocked() && state.stream) stopCapture()
      if (previousDown !== state.serviceDown || previousStt !== config.sttEnabled || previousPlugin !== config.pluginEnabled) {
        setMicOpen(!recognitionBlocked())
      }
    } catch (_) {}
  }

  function matchesHotkey(event) {
    const parts = config.hotkey.toLowerCase().split('+').map((part) => part.trim())
    const key = parts.find((part) => !['ctrl', 'shift', 'alt'].includes(part))
    return Boolean(key) &&
      parts.includes('ctrl') === (event.ctrlKey || event.metaKey) &&
      parts.includes('shift') === event.shiftKey &&
      parts.includes('alt') === event.altKey &&
      (event.key.toLowerCase() === key || event.code.toLowerCase() === key || event.code.toLowerCase() === `key${key}`)
  }

  function interruptForUser() {
    state.recognitionStandby = false
    state.captureUserAccepted = false
    interruptSpeech('user')
    setMicOpen(true)
    setStatus('Je vous écoute…')
  }

  els.mic.addEventListener('click', () => {
    if (speaking() || state.recognitionStandby) {
      interruptForUser()
      return
    }
    void toggleRecognition()
  })
  els.speaker.addEventListener('click', () => void toggleSynthesis())
  els.power.addEventListener('click', () => void togglePluginPower())
  els.voiceSelect.addEventListener('change', () => {
    config.voice = els.voiceSelect.value
    void api(`/api/plugins/${PLUGIN_ID}/settings?scope=global`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: { voice: config.voice }, scope: 'global' }),
    }).then(() => rpc('voice.settingsChanged', { settings: Object.assign({}, config, { voice: config.voice }) })).catch(() => undefined)
  })

  const unlock = () => unlockAudio()
  document.addEventListener('pointerdown', unlock, { once: true })
  document.addEventListener('keydown', unlock, { once: true })
  document.addEventListener('keydown', (event) => {
    if (!matchesHotkey(event) || !config.sttEnabled) return
    event.preventDefault()
    if (speaking() || state.recognitionStandby) {
      interruptForUser()
      return
    }
    void toggleRecognition()
  })
  window.addEventListener('resize', layoutWaveform)
  if (window.ResizeObserver) {
    waveformObserver = new ResizeObserver(layoutWaveform)
    waveformObserver.observe(els.waveMic)
    waveformObserver.observe(els.waveTts)
  }
  window.addEventListener('pagehide', () => {
    state.disposed = true
    if (waveformObserver) waveformObserver.disconnect()
    if (state.queue) state.queue.cancel('stop')
    stopCapture()
    if (audioContext) void audioContext.close()
  })

  window.__openfoxVoice = () => ({
    sessionId: config.sessionId,
    speaking: speaking(),
    capturing: state.capturing,
    busy: state.busy,
    micOpen: state.micOpen,
    recognitionStandby: state.recognitionStandby,
    capture: Boolean(state.stream),
    worklet: Boolean(state.captureNode),
    queue: state.queue ? state.queue.pending : 0,
    replyCursor: state.replyCursor,
    replyInitialized: state.replyInitialized,
    replyPending: state.replyQueue.length,
    replyDraining: state.replyDraining,
    lastSpokenMessageId: state.lastSpokenMessageId,
    events: state.events.slice(-160),
  })

  layoutWaveform()
  renderControls()
  void (async () => {
    const health = await readHealth()
    state.serviceDown = !health.up
    renderControls()
    if (health.up) {
      await refreshState()
      await pollReplies()
      if (config.sttEnabled && config.pluginEnabled) await setCaptureRequested(true)
      setStatus(health.ready ? 'Parlez quand vous voulez' : 'Démarrage du moteur…')
    } else {
      setStatus('Service vocal hors ligne', true)
    }
    setInterval(() => void pollReplies(), 300)
    setInterval(() => void pollCompletedSessionReply(), 300)
    setInterval(() => void refreshState(), 8000)
    setInterval(() => void rpc('voice.heartbeat', {}).catch(() => undefined), 15000)
    void rpc('voice.heartbeat', {}).catch(() => undefined)
  })()
})()
