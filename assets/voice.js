;(function () {
  'use strict'

  const params = new URLSearchParams(window.location.search)
  const config = {
    sessionId: params.get('session') || '',
    service: (params.get('service') || 'http://127.0.0.1:8791').replace(/\/+$/, ''),
    language: params.get('language') || 'fr',
    voice: params.get('voice') || 'piper-siwis',
    speed: Number(params.get('speed') || '1') || 1,
    autoSend: params.get('autosend') === '1',
    readReplies: params.get('read') !== '0',
    readMode: params.get('readmode') === 'full' ? 'full' : 'summary',
    readCode: params.get('readcode') === '1',
    progressNotes: params.get('progress') === '1',
    hotkey: params.get('hotkey') || 'ctrl+shift+space',
    silenceMs: Number(params.get('silence') || '900') || 900,
    maxSeconds: Number(params.get('maxseconds') || '60') || 60,
    sttEnabled: params.get('stt') !== '0',
    ttsEnabled: params.get('tts') !== '0',
    conversation: params.get('conv') === '1',
    sensitivity: params.get('sens') || '1',
    inputDevice: params.get('mic') || '',
    pluginEnabled: params.get('plugin') !== '0',
    echoTranscript: params.get('echo') !== '0',
    replyTailLines: Number(params.get('tail') || '4') || 4,
    wakeWordEnabled: params.get('fox') === '1',
  }

  const TOKEN = window.localStorage.getItem('openfox_token') || ''
  const PLUGIN_ID = 'openfox-voice'
  const TARGET_RATE = 16000

  const els = {
    bar: document.getElementById('bar'),
    mic: document.getElementById('mic'),
    meter: document.getElementById('meter'),
    waveform: document.getElementById('waveform'),
    waveMic: document.getElementById('wave-mic'),
    waveTts: document.getElementById('wave-tts'),
    timer: document.getElementById('timer'),
    timerValue: document.getElementById('timer-value'),
    status: document.getElementById('status'),
    level: document.getElementById('level'),
    speaker: document.getElementById('speaker'),
    power: document.getElementById('power'),
    fox: document.getElementById('fox'),
    lock: document.getElementById('mic-lock'),
    voiceSelect: document.getElementById('voice-select'),
  }

  const VOICE_CHOICES = ['piper-siwis', 'estelle', 'louis']

  function normalizeVoice(voice) {
    if (voice === 'ff_siwis' || voice === 'siwis') return 'piper-siwis'
    return VOICE_CHOICES.indexOf(voice) >= 0 ? voice : 'piper-siwis'
  }

  function syncVoiceSelect() {
    if (!els.voiceSelect) return
    els.voiceSelect.value = normalizeVoice(config.voice)
  }

  const state = {
    recording: false,
    busy: false,
    speaking: false,
    stream: null,
    context: null,
    sampleRate: TARGET_RATE,
    processor: null,
    chunks: [],
    speechDetected: false,
    lastVoiceAt: 0,
    startedAt: 0,
    cursor: 0,
    lastAssistantId: null,
    pending: { id: null, length: 0, stable: 0 },
    spoken: { id: null, length: 0 },
    audio: null,
    queue: [],
    playbackToken: 0,
    primed: false,
    sttEnabled: true,
    ttsEnabled: true,
    conversation: false,
    pluginEnabled: true,
    wakeWordEnabled: false,
    holdingTranscript: false,
    awaitingReply: false,
    replySince: null,
    spokenDomId: null,
    lastSentText: '',
    lastSubmitAt: 0,
    recentSpoken: [],
    earsClosedUntil: 0,
    ignoreCutoff: false,
    discardTranscript: false,
    phase: 'standby',
    micOpen: true,
    ttsAbort: null,
    paused: false,
    conversationTimer: null,
    wave: [],
    timerHandle: null,
    noiseFloor: 0.012,
    calibration: [],
    peak: 0,
    events: [],
    standby: false,
    speechPeak: 0,
    ambient: [],
    speechFrames: 0,
    source: null,
    muted: false,
    detecting: false,
    ring: [],
    buffer: [],
    barge: false,
    playbackPaused: false,
    playbackOffset: 0,
    playbackStartedAt: 0,
    playbackBuffer: null,
    playbackBlob: null,
    currentSentence: null,
    micMode: 'active',
    echoGain: 0.35,
    userOverTtsFrames: 0,
    powerUnlockTimer: null,
    powerLock: true,
    serviceReady: false,
    serviceDown: false,
  }

  let ttsRmsNow = 0

  const WAVE_BARS = 24
  state.wave = new Array(WAVE_BARS).fill(0)
  window.addEventListener('resize', function () {
    layoutWaveform(true)
  })

  state.sttEnabled = config.sttEnabled
  state.ttsEnabled = config.ttsEnabled
  state.conversation = config.conversation
  state.pluginEnabled = config.pluginEnabled
  state.wakeWordEnabled = config.wakeWordEnabled

  function audioConstraints() {
    const base = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    if (config.inputDevice) base.deviceId = { exact: config.inputDevice }
    return base
  }

  function trace(label) {
    state.events.push(`${new Date().toISOString().slice(11, 23)} ${label}`)
    while (state.events.length > 40) state.events.shift()
  }

  function applyToggles() {
    els.mic.setAttribute('aria-pressed', String(state.sttEnabled))
    els.mic.title = state.sttEnabled
      ? 'Reconnaissance vocale active — cliquer pour couper'
      : 'Reconnaissance vocale coupée — cliquer pour activer'
    els.speaker.dataset.off = state.ttsEnabled ? '0' : '1'
    els.speaker.title = state.ttsEnabled
      ? 'Synthèse vocale active — cliquer pour couper'
      : 'Synthèse vocale coupée — cliquer pour activer'
    if (els.power) {
      els.power.dataset.off = state.pluginEnabled ? '0' : '1'
      els.power.disabled = state.powerLock || (state.pluginEnabled ? !state.serviceReady : !state.serviceDown)
      els.power.title = els.power.disabled
        ? 'Service vocal en cours de changement'
        : state.pluginEnabled
          ? 'Arrêter le plugin'
          : 'Relancer le plugin'
    }
    if (els.fox) {
      els.fox.dataset.off = state.wakeWordEnabled ? '0' : '1'
      els.fox.setAttribute('aria-pressed', String(state.wakeWordEnabled))
      els.fox.title = state.wakeWordEnabled
        ? 'Filtre fox actif — cliquer pour tout envoyer'
        : 'Filtre fox désactivé — toute phrase est envoyée'
    }
    els.mic.disabled = !state.pluginEnabled
    els.speaker.disabled = !state.pluginEnabled
    if (!state.pluginEnabled) {
      if (state.standby) stopStandby()
      if (state.recording) void stopRecording(false)
      if (state.speaking || state.queue.length > 0) stopPlayback()
    }
    if (!state.sttEnabled && state.recording) void stopRecording(false)
    if (!state.ttsEnabled && (state.speaking || state.queue.length > 0)) stopPlayback()
    if (!state.conversation) {
      if (state.conversationTimer) clearTimeout(state.conversationTimer)
      state.conversationTimer = null
      state.awaitingReply = false
      stopStandby()
    } else if (state.sttEnabled && !state.paused) {
      scheduleListen(300)
    }
  }

  function setToggles(sttEnabled, ttsEnabled, conversation, pluginEnabled) {
    const nextConversation = conversation === undefined ? state.conversation : conversation
    const nextPlugin = pluginEnabled === undefined ? state.pluginEnabled : pluginEnabled
    if (
      sttEnabled === state.sttEnabled &&
      ttsEnabled === state.ttsEnabled &&
      nextConversation === state.conversation &&
      nextPlugin === state.pluginEnabled
    ) {
      return
    }
    state.sttEnabled = sttEnabled
    state.ttsEnabled = ttsEnabled
    state.conversation = nextConversation
    state.pluginEnabled = nextPlugin
    applyToggles()
    if (state.pluginEnabled && state.conversation) scheduleListen(400)
  }

  function scheduleListen(delay) {
    if (state.conversationTimer) clearTimeout(state.conversationTimer)
    state.conversationTimer = setTimeout(function () {
      state.conversationTimer = null
      startConversation()
    }, delay)
  }

  function startConversation() {
    if (!state.conversation || state.paused || !state.sttEnabled) return
    if (state.recording || state.busy || state.speaking) return
    if (state.queue.length > 0) return
    if (state.muted) unmuteCapture()
    if (state.standby) {
      setStatus('Parlez quand vous voulez')
      return
    }
    void startStandby()
  }

  async function startStandby() {
    if (state.standby || state.recording || !state.sttEnabled || state.paused) return
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints(),
      })
    } catch (error) {
      setStatus('Micro refusé — autorise le microphone pour OpenFox', true)
      return
    }
    state.context = new (window.AudioContext || window.webkitAudioContext)()
    state.sampleRate = state.context.sampleRate
    const source = state.context.createMediaStreamSource(state.stream)
    state.source = source
    state.muted = false
    state.processor = state.context.createScriptProcessor(2048, 1, 1)
    state.calibration = []
    state.ring = []
    state.buffer = []
    state.detecting = false
    state.speechPeak = 0
    state.peak = 0
    state.processor.onaudioprocess = function (event) {
      onStandbyFrame(event.inputBuffer.getChannelData(0))
    }
    source.connect(state.processor)
    state.processor.connect(state.context.destination)
    state.standby = true
    state.phase = 'standby'
    state.micOpen = true
    els.mic.classList.add('active')
    setStatus('Parlez quand vous voulez')
  }

  function setTracks(enabled) {
    state.micOpen = enabled
    if (els.lock) els.lock.hidden = enabled
    if (!state.stream) return
    state.stream.getTracks().forEach(function (track) {
      track.enabled = enabled
    })
  }

  function muteCapture() {
    setTracks(false)
    state.ring.length = 0
    state.buffer = []
    state.detecting = false
    if (els.meter) els.meter.classList.remove('live')
    stopTimer()
    resetMeter()
    if (!state.standby || state.muted || !state.source) {
      state.muted = true
      return
    }
    try {
      state.source.disconnect(state.processor)
    } catch (error) {
      /* already disconnected */
    }
    state.muted = true
  }

  function unmuteCapture() {
    setTracks(true)
    if (!state.standby || !state.muted || !state.source) return
    try {
      state.source.connect(state.processor)
    } catch (error) {
      /* already connected */
    }
    state.muted = false
    state.ring.length = 0
    state.calibration = []
  }

  function suspendStandby() {
    state.phase = 'processing'
    muteCapture()
  }

  function resumeStandby() {
    state.phase = 'standby'
    state.speaking = false
    state.micMode = 'active'
    state.userOverTtsFrames = 0
    state.earsClosedUntil = 0
    if (!state.pluginEnabled || !state.sttEnabled) return
    if (!state.standby) {
      void startStandby()
      return
    }
    unmuteCapture()
  }

  function stopStandby() {
    if (!state.standby) return
    state.standby = false
    state.detecting = false
    state.muted = false
    state.source = null
    els.mic.classList.remove('active')
    if (els.meter) els.meter.classList.remove('live')
    stopTimer()
    resetMeter()
    clearMicWaveform()
    try {
      state.processor.disconnect()
      state.stream.getTracks().forEach(function (track) {
        track.stop()
      })
      void state.context.close()
    } catch (error) {
      /* ignore teardown errors */
    }
    state.processor = null
    state.stream = null
  }

  function keepCaptureOpen() {
    if (!state.sttEnabled || state.paused || !state.pluginEnabled) return
    if (!state.standby) {
      if (state.conversation) void startStandby()
      return
    }
    if (state.muted) unmuteCapture()
    setTracks(true)
  }

  function onStandbyFrame(input) {
    if (!state.standby) return
    const copy = new Float32Array(input.length)
    copy.set(input)
    pushMicWaveform(copy)
    const listening = state.phase === 'standby' || state.phase === 'speaking'
    if (!listening || !state.micOpen) {
      state.ring.length = 0
      state.buffer = []
      state.detecting = false
      return
    }
    let sum = 0
    for (let index = 0; index < input.length; index += 1) sum += input[index] * input[index]
    const rms = Math.sqrt(sum / input.length)

    if (state.calibration.length < 16) {
      state.calibration.push(rms)
      const sorted = state.calibration.slice().sort(function (a, b) {
        return a - b
      })
      const median = sorted[Math.floor(sorted.length / 2)] || 0.004
      state.noiseFloor = Math.min(0.03, Math.max(0.005, median * 2.2))
      if (state.peak < rms) state.peak = rms
      els.level.textContent = `${rms.toFixed(3)}/${state.noiseFloor.toFixed(3)}`
      return
    }

    updateMeter(rms)
    if (state.peak < rms) state.peak = rms
    els.level.textContent = `${rms.toFixed(3)}/${state.noiseFloor.toFixed(3)}`

    if (state.busy || state.muted || Date.now() < state.earsClosedUntil) {
      state.ring.length = 0
      state.buffer = []
      state.detecting = false
      return
    }

    const passive = state.speaking && !state.playbackPaused && !state.barge
    if (passive) {
      state.micMode = 'passive'
      const reference = ttsReference(copy.length)
      const user = reference
        ? residualHearsUser(copy, reference, state.sampleRate || TARGET_RATE, state.noiseFloor)
        : ttsRmsNow < 0.008 && rms > Math.max(state.noiseFloor * 1.6, 0.01)
      state.userOverTtsFrames = user ? (state.userOverTtsFrames || 0) + 1 : 0
      state.ring.push(copy)
      if (state.ring.length > 16) state.ring.shift()
      if (state.userOverTtsFrames < 3) return
      state.micMode = 'active'
      state.userOverTtsFrames = 0
      pauseSpeechForBarge()
    } else if (!state.speaking) {
      state.micMode = 'active'
    }

    state.ring.push(copy)
    if (state.ring.length > 16) state.ring.shift()

    const now = Date.now()
    if (!state.detecting) {
      state.ambient.push(rms)
      if (state.ambient.length > 60) state.ambient.shift()
      if (state.ambient.length >= 20) {
        const sorted = state.ambient.slice().sort(function (a, b) {
          return a - b
        })
        const median = sorted[Math.floor(sorted.length / 2)]
        const target = Math.min(0.02, Math.max(0.005, median * 1.6))
        state.noiseFloor = state.noiseFloor * 0.92 + target * 0.08
      }
    }

    if (!state.detecting && rms > state.noiseFloor * 0.7 && state.noiseFloor > 0.008) {
      state.quietFrames = (state.quietFrames || 0) + 1
      if (state.quietFrames > 120) {
        state.noiseFloor = Math.max(0.005, state.noiseFloor * 0.85)
        state.quietFrames = 0
      }
    }

    const sensitivity = Number(config.sensitivity) > 0 ? Number(config.sensitivity) : 1
    const speakingBoost = state.speaking && !state.playbackPaused ? 1.45 : 1
    const voiceThreshold = Math.max(state.noiseFloor * 1.25 * sensitivity * speakingBoost, 0.005)
    const silenceThreshold = Math.max(state.noiseFloor * 1.05 * sensitivity, state.speechPeak * 0.08)

    if (rms > voiceThreshold) {
      state.quietFrames = 0
      if (!state.detecting) {
        state.detecting = true
        state.buffer = state.ring.slice()
        state.startedAt = now
        state.speechPeak = rms
        state.speechFrames = 1
        if (els.meter) els.meter.classList.add('live')
        startTimer()
        if (state.speaking || state.queue.length > 0 || state.playbackPaused) pauseSpeechForBarge()
        setStatus('Je vous écoute…')
      }
      state.lastVoiceAt = now
      state.speechFrames = (state.speechFrames || 0) + 1
      if (rms > state.speechPeak) state.speechPeak = rms
    }

    if (!state.detecting) return
    state.buffer.push(copy)

    const silentFor = now - state.lastVoiceAt
    if (silentFor > config.silenceMs && rms < silenceThreshold) {
      trace(`fin: silence ${silentFor} ms · rms ${rms.toFixed(3)} · seuil ${silenceThreshold.toFixed(3)}`)
      finishUtterance()
      return
    }
    if (silentFor > config.silenceMs * 1.6) {
      trace(`fin: silence long ${silentFor} ms`)
      finishUtterance()
      return
    }
    if (now - state.startedAt > config.maxSeconds * 1000) finishUtterance()
  }

  function finishUtterance() {
    if (!state.detecting) return
    state.detecting = false
    state.speechPeak = 0
    if (els.meter) els.meter.classList.remove('live')
    stopTimer()
    const chunks = state.buffer
    state.buffer = []
    state.ring = []
    resetMeter()
    if (chunks.length < 2 || (state.speechFrames || 0) < 3) {
      trace(`ignoré: trop court (${state.speechFrames || 0} trames)`)
      state.speechFrames = 0
      if (state.barge) resumeAfterBarge()
      else setStatus('Parlez quand vous voulez')
      return
    }
    state.speechFrames = 0
    const merged = downsample(mergeChunks(chunks), state.sampleRate || TARGET_RATE)
    state.speechDetected = true
    suspendStandby()
    void transcribeAudio(encodeWav(merged, TARGET_RATE))
  }

  async function toggleModule(target) {
    try {
      const result = await rpc('voice.setToggle', { target: target, value: 'toggle' })
      setToggles(result.sttEnabled, result.ttsEnabled, result.conversation, result.pluginEnabled)
      if (target === 'conversation') {
        state.paused = false
        setStatus(result.conversation ? 'Conversation activée' : 'Conversation coupée')
      } else if (target === 'stt') {
        setStatus(result.sttEnabled ? 'Dictée activée' : 'Dictée désactivée')
      } else {
        setStatus(result.ttsEnabled ? 'Lecture activée' : 'Lecture désactivée')
      }
    } catch (error) {
      setStatus('Basculement impossible', true)
    }
  }

  async function pollState() {
    try {
      const result = await rpc('voice.state')
      if (!result) return
      if (!state.powerLock) setToggles(result.sttEnabled, result.ttsEnabled, result.conversation, result.pluginEnabled)
      if (result.health) applyServiceHealth({ up: result.health.reachable !== false, ready: Boolean(result.health.ready) })
      if (result.settings) {
        config.voice = normalizeVoice(result.settings.voice || config.voice)
        syncVoiceSelect()
        config.speed = Number(result.settings.speed) || config.speed
        config.autoSend = Boolean(result.settings.autoSend)
        config.readReplies = Boolean(result.settings.readReplies)
        config.readMode = result.settings.readMode === 'full' ? 'full' : 'summary'
        config.readCode = Boolean(result.settings.readCode)
        config.progressNotes = Boolean(result.settings.progressNotes)
        config.language = result.settings.language || config.language
        config.inputDevice = result.settings.inputDevice || ''
        config.sensitivity = String(result.settings.sensitivity || '1')
        if (typeof result.settings.echoTranscript === 'boolean') config.echoTranscript = result.settings.echoTranscript
        if (result.settings.replyTailLines) config.replyTailLines = Number(result.settings.replyTailLines) || config.replyTailLines
        if (typeof result.settings.wakeWordEnabled === 'boolean') {
          state.wakeWordEnabled = result.settings.wakeWordEnabled
          config.wakeWordEnabled = result.settings.wakeWordEnabled
        }
      }
      if (typeof result.pluginEnabled === 'boolean') state.pluginEnabled = result.pluginEnabled
      if (els.fox) {
        els.fox.dataset.off = state.wakeWordEnabled ? '0' : '1'
        els.fox.setAttribute('aria-pressed', String(state.wakeWordEnabled))
      }
    } catch (error) {
      /* silent */
    }
  }

  function setStatus(text, isError) {
    els.status.textContent = text
    els.status.classList.toggle('error', Boolean(isError))
  }

  function apiHeaders(extra) {
    const headers = Object.assign({}, extra || {})
    if (TOKEN) headers['x-session-token'] = TOKEN
    return headers
  }

  async function api(path, init) {
    const options = Object.assign({}, init || {})
    options.headers = apiHeaders(options.headers)
    return fetch(path, options)
  }

  async function rpc(method, rpcParams) {
    const response = await api(`/api/plugins/${PLUGIN_ID}/rpc/${encodeURIComponent(method)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ params: rpcParams || {} }),
    })
    if (!response.ok) throw new Error(`rpc ${method} failed (${response.status})`)
    const payload = await response.json()
    return payload.result
  }

  function updateMeter(level) {
    state.wave.push(Math.min(1, level * 7))
    while (state.wave.length > WAVE_BARS) state.wave.shift()
    if (!els.meter) return
    const bars = els.meter.querySelectorAll('span')
    for (let index = 0; index < bars.length; index += 1) {
      const value = state.wave[index] || 0
      bars[index].style.height = Math.max(2, Math.round(2 + value * 20)) + 'px'
    }
  }

  function resetMeter() {
    if (els.meter) els.meter.classList.remove('live')
    state.wave = new Array(WAVE_BARS).fill(0)
    if (!els.meter) return
    els.meter.querySelectorAll('span').forEach(function (bar) {
      bar.style.height = '2px'
    })
  }

  function startTimer() {
    const startedAt = Date.now()
    els.timer.hidden = false
    els.timerValue.textContent = '0:00'
    if (state.timerHandle) clearInterval(state.timerHandle)
    state.timerHandle = setInterval(function () {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000)
      els.timerValue.textContent = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`
    }, 200)
  }

  function stopTimer() {
    if (state.timerHandle) clearInterval(state.timerHandle)
    state.timerHandle = null
    els.timer.hidden = true
  }

  function downsample(buffer, sourceRate) {
    if (sourceRate === TARGET_RATE) return buffer
    if (sourceRate % TARGET_RATE === 0) {
      const factor = sourceRate / TARGET_RATE
      const usable = buffer.length - (buffer.length % factor)
      const output = new Float32Array(usable / factor)
      for (let index = 0; index < output.length; index += 1) {
        let sum = 0
        for (let offset = 0; offset < factor; offset += 1) sum += buffer[index * factor + offset]
        output[index] = sum / factor
      }
      return output
    }
    const ratio = sourceRate / TARGET_RATE
    const length = Math.floor(buffer.length / ratio)
    const output = new Float32Array(length)
    for (let index = 0; index < length; index += 1) {
      const position = index * ratio
      const left = Math.floor(position)
      const right = Math.min(buffer.length - 1, left + 1)
      const weight = position - left
      output[index] = buffer[left] * (1 - weight) + buffer[right] * weight
    }
    return output
  }

  function encodeWav(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2)
    const view = new DataView(buffer)
    const writeString = function (offset, text) {
      for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index))
    }
    writeString(0, 'RIFF')
    view.setUint32(4, 36 + samples.length * 2, true)
    writeString(8, 'WAVE')
    writeString(12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    writeString(36, 'data')
    view.setUint32(40, samples.length * 2, true)
    let peak = 0
    for (let index = 0; index < samples.length; index += 1) {
      const magnitude = Math.abs(samples[index])
      if (magnitude > peak) peak = magnitude
    }
    const gain = peak > 0.0001 && peak < 0.5 ? Math.min(16, 0.85 / peak) : 1
    let offset = 44
    for (let index = 0; index < samples.length; index += 1) {
      const value = Math.max(-1, Math.min(1, samples[index] * gain))
      view.setInt16(offset, value < 0 ? value * 0x8000 : value * 0x7fff, true)
      offset += 2
    }
    return new Blob([view], { type: 'audio/wav' })
  }

  function mergeChunks(chunks) {
    let total = 0
    chunks.forEach(function (chunk) {
      total += chunk.length
    })
    const merged = new Float32Array(total)
    let offset = 0
    chunks.forEach(function (chunk) {
      merged.set(chunk, offset)
      offset += chunk.length
    })
    return merged
  }

  async function startRecording() {
    if (!state.sttEnabled) {
      setStatus('Dictée désactivée')
      return
    }
    if (state.recording || state.busy) return
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() })
    } catch (error) {
      setStatus('Micro refusé', true)
      return
    }
    state.context = new (window.AudioContext || window.webkitAudioContext)()
    state.sampleRate = state.context.sampleRate
    const source = state.context.createMediaStreamSource(state.stream)
    state.processor = state.context.createScriptProcessor(2048, 1, 1)
    state.chunks = []
    state.speechDetected = false
    state.calibration = []
    state.noiseFloor = 0.012
    state.peak = 0
    state.lastVoiceAt = Date.now()
    state.startedAt = Date.now()
    state.recording = true
    els.mic.classList.add('active')
    if (els.meter) els.meter.classList.add('live')
    startTimer()
    setStatus('Enregistrement…')

    state.processor.onaudioprocess = function (event) {
      const input = event.inputBuffer.getChannelData(0)
      const copy = new Float32Array(input.length)
      copy.set(input)
      pushMicWaveform(copy)
      state.chunks.push(copy)
      let sum = 0
      for (let index = 0; index < input.length; index += 1) sum += input[index] * input[index]
      const rms = Math.sqrt(sum / input.length)
      updateMeter(rms)
      const now = Date.now()
      if (state.peak < rms) state.peak = rms
      const elapsed = now - state.startedAt
      if (elapsed < 500) {
        state.calibration.push(rms)
        if (elapsed < 450) return
        const sorted = state.calibration.slice().sort(function (a, b) {
          return a - b
        })
        const median = sorted[Math.floor(sorted.length / 2)] || 0.004
        state.noiseFloor = Math.min(0.06, Math.max(0.004, median * 3))
        state.lastVoiceAt = now
        return
      }
      if (rms > state.noiseFloor) {
        state.speechDetected = true
        state.lastVoiceAt = now
      }
      const silentFor = now - state.lastVoiceAt
      if (state.speechDetected && silentFor > config.silenceMs) {
        stopRecording(true)
        return
      }
      if (now - state.startedAt > config.maxSeconds * 1000) {
        stopRecording(true)
        return
      }
      if (!state.speechDetected && elapsed > 8000) {
        state.silentMic = true
        stopRecording(false)
      }
    }

    source.connect(state.processor)
    state.processor.connect(state.context.destination)
  }

  async function stopRecording(transcribe) {
    if (!state.recording) return
    state.recording = false
    els.mic.classList.remove('active')
    if (els.meter) els.meter.classList.remove('live')
    stopTimer()
    clearMicWaveform()
    try {
      state.processor.disconnect()
      state.stream.getTracks().forEach(function (track) {
        track.stop()
      })
      await state.context.close()
    } catch (error) {
      /* ignore teardown errors */
    }
    const chunks = state.chunks
    state.chunks = []
    if (!transcribe || chunks.length === 0) {
      resetMeter()
      if (state.silentMic) {
        state.silentMic = false
        setStatus(`Aucun son détecté (max ${state.peak.toFixed(3)}) — vérifie le micro`, true)
        return
      }
      setStatus(state.conversation ? 'Parlez quand vous voulez' : 'Prêt')
      if (state.conversation) scheduleListen(500)
      return
    }
    const merged = downsample(mergeChunks(chunks), state.sampleRate || TARGET_RATE)
    resetMeter()
    await transcribeAudio(encodeWav(merged, TARGET_RATE))
  }

  function signalLevel(samples) {
    if (!samples || samples.length === 0) return 0
    let sum = 0
    for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index]
    return Math.sqrt(sum / samples.length)
  }

  function resampleLinear(samples, sourceRate, targetRate) {
    if (!samples || samples.length === 0 || sourceRate === targetRate) return samples
    const ratio = sourceRate / targetRate
    const count = Math.max(1, Math.round(samples.length / ratio))
    const output = new Float32Array(count)
    for (let index = 0; index < count; index += 1) {
      const position = index * ratio
      const left = Math.floor(position)
      const right = Math.min(samples.length - 1, left + 1)
      const frac = position - left
      output[index] = samples[left] * (1 - frac) + samples[right] * frac
    }
    return output
  }

  function ttsReference(micCount) {
    const buffer = state.playbackBuffer
    if (!buffer || !audioCtx || !state.playbackStartedAt) return null
    const micRate = state.sampleRate || TARGET_RATE
    const sourceRate = buffer.sampleRate
    const elapsed = Math.max(0, audioCtx.currentTime - state.playbackStartedAt)
    const playhead = (state.playbackOffset || 0) + elapsed
    const maxLag = Math.ceil(0.22 * micRate)
    const need = Math.ceil((micCount + maxLag + 8) * sourceRate / micRate) + 2
    const end = Math.min(buffer.length, Math.max(0, Math.floor(playhead * sourceRate)))
    const start = Math.max(0, end - need)
    if (end - start < 8) return null
    const slice = buffer.getChannelData(0).subarray(start, end)
    return resampleLinear(slice, sourceRate, micRate)
  }

  function cancelTtsEcho(mic, tts, sampleRate) {
    const count = mic.length
    const maxLag = Math.max(0, Math.floor(0.22 * Math.max(1, sampleRate)))
    let bestError = Infinity
    let bestLag = 0
    let bestGain = 0
    let bestResidual = null

    function consider(lag) {
      if (tts.length < count + lag) return
      const start = tts.length - count - lag
      let dot = 0
      let refEnergy = 0
      for (let index = 0; index < count; index += 1) {
        const ref = tts[start + index]
        dot += mic[index] * ref
        refEnergy += ref * ref
      }
      const gain = Math.min(2, Math.max(0, dot / (refEnergy + 1e-12)))
      const residual = new Float32Array(count)
      let error = 0
      for (let index = 0; index < count; index += 1) {
        const value = mic[index] - gain * tts[start + index]
        residual[index] = value
        error += value * value
      }
      error = Math.sqrt(error / count)
      if (error < bestError) {
        bestError = error
        bestLag = lag
        bestGain = gain
        bestResidual = residual
      }
    }

    const step = maxLag > 32 ? 4 : 1
    for (let lag = 0; lag <= maxLag; lag += step) consider(lag)
    if (step > 1) {
      const from = Math.max(0, bestLag - step)
      const to = Math.min(maxLag, bestLag + step)
      for (let lag = from; lag <= to; lag += 1) consider(lag)
    }
    return { residual: bestResidual, lag: bestLag, gain: bestGain }
  }

  function residualHearsUser(mic, tts, sampleRate, noiseFloor) {
    const micLevel = signalLevel(mic)
    const floor = Math.max(0, noiseFloor)
    if (micLevel < Math.max(floor * 1.4, 0.008)) return false
    if (!tts || tts.length === 0 || signalLevel(tts) < 0.008) return micLevel > Math.max(floor * 1.6, 0.01)
    const cancelled = cancelTtsEcho(mic, tts, sampleRate)
    if (!cancelled.residual) return false
    const residualLevel = signalLevel(cancelled.residual)
    const threshold = Math.max(floor * 2.2, 0.012)
    return residualLevel > threshold && residualLevel > micLevel * 0.38
  }

  function micHearsUser(micRms, ttsRms, noiseFloor, echoGain) {
    const mic = Math.max(0, micRms)
    const tts = Math.max(0, ttsRms)
    const floor = Math.max(0, noiseFloor)
    const gain = Math.min(1.5, Math.max(0.05, echoGain))
    if (tts < 0.008) return mic > Math.max(floor * 1.6, 0.01)
    const echo = tts * gain
    return mic > Math.max(floor * 1.8, 0.012, echo * 1.55 + 0.008)
  }

  function classifyBargeIn(text) {
    const phrase = normalizeForMatch(text)
    if (!phrase || phrase.length < 2) return 'resume'
    if (/^(arrete|arrete toi|arrete de parler|arretez|stop|stoppe|tais toi|silence|coupe|coupe la parole|assez|ca suffit|chut|n en dis pas plus|shut up|be quiet)$/.test(phrase)) {
      return 'stop'
    }
    if (/^(oui|ouais|ok|okay|d accord|mm|mmm|mmh|hmm|hum|ah|euh|continue|vas y|je t ecoute|go on|uh huh|hein|ouais ouais)$/.test(phrase)) {
      return 'resume'
    }
    return 'reply'
  }

  function pauseSpeechForBarge() {
    if (state.playbackPaused) return
    state.barge = true
    state.playbackPaused = true
    state.micMode = 'active'
    if (audioCtx && state.playbackBuffer) {
      const played = Math.max(0, audioCtx.currentTime - (state.playbackStartedAt || audioCtx.currentTime))
      state.playbackOffset = Math.min(state.playbackBuffer.duration, (state.playbackOffset || 0) + played)
    }
    if (state.audio) {
      try {
        if (state.audio.stop) state.audio.stop()
        else state.audio.pause()
      } catch (error) {
        /* already stopped */
      }
    }
    stopWaveform()
    trace(`barge pause offset=${(state.playbackOffset || 0).toFixed(2)}`)
  }

  function resumeAfterBarge() {
    state.barge = false
    state.playbackPaused = false
    state.micMode = 'passive'
    state.userOverTtsFrames = 0
    state.phase = 'speaking'
    state.busy = false
    keepCaptureOpen()
    setStatus('Voix…')
  }

  function dropPausedSpeech() {
    state.barge = false
    state.playbackPaused = false
    state.playbackOffset = 0
    state.playbackBuffer = null
    state.playbackBlob = null
    state.currentSentence = null
    state.queue = []
    state.speaking = false
    state.playbackToken += 1
    if (state.ttsAbort) {
      try {
        state.ttsAbort.abort()
      } catch (error) {
        /* already aborted */
      }
      state.ttsAbort = null
    }
    if (state.audio) {
      try {
        if (state.audio.stop) state.audio.stop()
        else state.audio.pause()
      } catch (error) {
        /* ignore */
      }
      state.audio = null
    }
    stopWaveform()
  }

  async function transcribeAudio(blob) {
    if (!state.speechDetected) {
      setStatus(`Aucun son détecté (max ${state.peak.toFixed(3)}) — vérifie le micro`, true)
      if (state.barge) resumeAfterBarge()
      return
    }
    if (state.discardTranscript) {
      if (state.barge) resumeAfterBarge()
      return
    }
    if (state.speaking && !state.barge && !state.playbackPaused) {
      trace('stt ignoré: micro en veille pendant la synthèse')
      return
    }
    state.busy = true
    setStatus('Transcription…')
    try {
      const form = new FormData()
      form.append('audio', blob, 'dictation.wav')
      const language = config.language === 'auto' ? '' : config.language
      const response = await fetch(
        `${config.service}/stt?language=${encodeURIComponent(language || 'fr')}`,
        { method: 'POST', body: form },
      )
      if (!response.ok) throw new Error(`stt ${response.status}`)
      const payload = await response.json()
      const text = (payload.text || '').trim()
      if (!text) {
        if (state.barge) {
          resumeAfterBarge()
          return
        }
        setStatus(state.conversation ? 'Parlez quand vous voulez' : 'Transcription vide')
        if (state.conversation) scheduleListen(500)
        return
      }
      if (state.barge) {
        let action = classifyBargeIn(text)
        try {
          const decision = await fetch(`${config.service}/barge`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: text }),
          })
          if (decision.ok) {
            const body = await decision.json()
            if (body && (body.action === 'stop' || body.action === 'resume' || body.action === 'reply')) action = body.action
          }
        } catch (error) {
          /* local classification already applied */
        }
        if (isRecentEcho(text)) action = 'resume'
        trace(`barge ${action}: ${text}`)
        if (action === 'resume') {
          resumeAfterBarge()
          return
        }
        dropPausedSpeech()
        if (action === 'stop') {
          resumeStandby()
          setStatus('Lecture coupée')
          return
        }
      }
      const mode = await deliverTranscript(text)
      if (mode === 'sent') {
        state.awaitingReply = true
        state.awaitingSince = Date.now()
        state.phase = 'processing'
        muteCapture()
        setStatus(text)
        scheduleReplyWatchdog()
      } else {
        if (mode !== 'verrou') void rpc('voice.turn', { event: 'speak-end' }).catch(function () {})
        resumeStandby()
        if (mode === 'echo') setStatus('Écho ignoré')
        else if (mode === 'ignored') setStatus('Ignoré — dis « fox »')
        else if (mode === 'doublon') setStatus(text)
        else if (mode === 'ferme') setStatus(state.sttEnabled ? 'Écho ignoré' : 'Micro coupé')
        else if (mode !== 'verrou') setStatus(`Envoi impossible (${mode})`, true)
      }
    } catch (error) {
      if (state.barge) resumeAfterBarge()
      else resumeStandby()
      setStatus('Service vocal injoignable', true)
    } finally {
      state.busy = false
    }
  }

  function waitForSpeech() {
    return new Promise(function (resolve) {
      const started = Date.now()
      const timer = setInterval(function () {
        if ((!state.speaking && state.queue.length === 0) || Date.now() - started > 20000) {
          clearInterval(timer)
          resolve()
        }
      }, 80)
    })
  }

  function containsFox(text) {
    return text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .indexOf('fox') >= 0
  }

  function normalizeForMatch(text) {
    return String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  function rememberSpoken(text) {
    const norm = normalizeForMatch(text)
    if (!norm) return
    const now = Date.now()
    state.recentSpoken.push({ norm: norm, at: now })
    state.recentSpoken = state.recentSpoken.filter(function (entry) {
      return now - entry.at < 15000
    }).slice(-12)
  }

  function isRecentEcho(text) {
    const norm = normalizeForMatch(text)
    if (!norm) return false
    const now = Date.now()
    return state.recentSpoken.some(function (entry) {
      if (now - entry.at > 15000) return false
      if (entry.norm === norm) return true
      if (norm.length <= 32 && entry.norm.indexOf(norm) >= 0) return true
      return false
    })
  }

  async function deliverTranscript(text) {
    const phrase = text.replace(/\s+/g, ' ').trim()
    if (!phrase) return 'vide'
    if (state.wakeWordEnabled && !containsFox(phrase)) {
      setStatus('Ignoré — dis « fox »')
      state.awaitingReply = false
      return 'ignored'
    }
    if (state.ignoreCutoff && isCutoffPhrase(phrase)) {
      setStatus('Micro coupé')
      return 'ferme'
    }
    if (isRecentEcho(phrase)) {
      setStatus('Écho ignoré')
      return 'echo'
    }
    if (phrase === state.lastSentText && Date.now() - state.lastSubmitAt < 8000) {
      setStatus(phrase)
      return 'doublon'
    }
    state.lastSentText = phrase
    state.lastSubmitAt = Date.now()
    state.holdingTranscript = true
    setStatus(phrase)
    els.status.title = phrase
    let mode = 'echec'
    try {
      const result = await rpc('voice.submit', { text: phrase, sessionId: config.sessionId })
      mode = result && result.ok ? 'sent' : result && result.error ? result.error : 'echec'
    } catch (error) {
      mode = 'echec'
    }
    state.holdingTranscript = false
    setStatus(phrase)
    return mode
  }

  function insertIntoComposer(text) {
    let doc = document
    try {
      if (window.parent && window.parent.document) doc = window.parent.document
    } catch (error) {
      doc = document
    }
    const area = doc.querySelector('textarea, [contenteditable="true"]')
    if (!area) return false
    if (area.tagName === 'TEXTAREA') {
      const prototype = doc.defaultView.HTMLTextAreaElement.prototype
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set
      setter.call(area, area.value ? `${area.value} ${text}` : text)
      area.dispatchEvent(new Event('input', { bubbles: true }))
      area.focus()
      return true
    }
    area.textContent = `${area.textContent || ''} ${text}`
    area.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }

  function extractSpokenSummary(content) {
    const match = /<!--\s*say\s*:\s*([\s\S]*?)-->/i.exec(content) || /<say>([\s\S]*?)<\/say>/i.exec(content)
    if (!match) return null
    const summary = match[1].replace(/\s+/g, ' ').trim()
    return summary || null
  }

  function fallbackSummary(content) {
    const stripped = content.replace(/<!--\s*say\s*:\s*[\s\S]*?-->/gi, '')
    const blocks = stripped.split(/\n{2,}/).map(function (block) {
      return block.trim()
    })
    const first = blocks.find(function (block) {
      return block && block.indexOf('```') !== 0
    })
    if (!first) return ''
    return first.replace(/[#>*_`|-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 320)
  }

  function splitSentences(text) {
    const normalized = text.replace(/\s+/g, ' ').trim()
    if (!normalized) return []
    const parts = normalized.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) || [normalized]
    return parts.map(function (part) {
      return part.trim()
    }).filter(Boolean)
  }

  function interruptSpeech() {
    trace('interruptSpeech')
    armCutoffGuard()
    state.playbackToken += 1
    state.queue = []
    state.speaking = false
    state.barge = false
    state.playbackPaused = false
    state.playbackOffset = 0
    state.playbackBuffer = null
    state.playbackBlob = null
    state.currentSentence = null
    state.awaitingReply = false
    if (state.replyTimer) clearTimeout(state.replyTimer)
    if (state.ttsAbort) {
      try {
        state.ttsAbort.abort()
      } catch (error) {
        /* already aborted */
      }
      state.ttsAbort = null
    }
    if (state.audio) {
      try {
        if (state.audio.stop) state.audio.stop()
        else {
          state.audio.pause()
          state.audio.currentTime = 0
        }
      } catch (error) {
        /* ignore */
      }
      state.audio = null
    }
    if (state.pending && state.pending.id) {
      state.spoken = { id: state.pending.id, length: state.pending.length || 0 }
      state.lastAssistantId = state.pending.id
    }
    void rpc('voice.turn', { event: 'stop' }).catch(function () {})
    resumeStandby()
    setStatus('Lecture coupée')
  }

  function stopPlayback() {
    interruptSpeech()
  }

  function frenchNumber(value, feminine) {
    const units = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize']
    if (value === 1) return feminine ? 'une' : 'un'
    if (value < 17) return units[value] || String(value)
    if (value < 20) return `dix-${units[value - 10]}`
    const tens = ['vingt', 'trente', 'quarante', 'cinquante'][Math.floor(value / 10) - 2]
    const rest = value % 10
    if (rest === 0) return tens
    if (rest === 1) return `${tens}-et-${feminine ? 'une' : 'un'}`
    return `${tens}-${frenchNumber(rest, feminine)}`
  }

  function speakClock(hours, minutes) {
    const hour = ((hours % 24) + 24) % 24
    if (hour === 0 && minutes === 0) return 'minuit'
    if (hour === 12 && minutes === 0) return 'midi'
    const hourWord = hour === 0 ? 'zéro' : frenchNumber(hour, true)
    const hourUnit = hour === 1 ? 'heure' : 'heures'
    if (minutes === 0) return `${hourWord} ${hourUnit}`
    return `${hourWord} ${hourUnit} ${frenchNumber(minutes, true)}`
  }

  function normalizeSpokenTimes(text) {
    return text.replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, function (_match, hours, minutes) {
      return speakClock(Number(hours), Number(minutes))
    })
  }

  function isCutoffPhrase(text) {
    const phrase = normalizeForMatch(text).replace(/[.!?]+$/g, '').trim()
    return /^(merci|merci beaucoup|de rien|thank you|thanks)$/.test(phrase)
  }

  function armCutoffGuard() {
    state.ignoreCutoff = true
    state.discardTranscript = true
    if (state.cutoffTimer) clearTimeout(state.cutoffTimer)
    state.cutoffTimer = setTimeout(function () {
      state.ignoreCutoff = false
      state.discardTranscript = false
    }, 3000)
  }

  function enqueue(text, priority) {
    text = normalizeSpokenTimes(String(text || ''))
      .replace(/system\s*prompt\s*[·.•-]?\s*injecté\.?/gi, '')
      .replace(/terminé,\s*je te lis la réponse\.?/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!text || (state.ignoreCutoff && isCutoffPhrase(text))) return
    rememberSpoken(text)
    const sentences = splitSentences(text)
    if (priority) state.queue = sentences.concat(state.queue)
    else state.queue = state.queue.concat(sentences)
    void drainQueue()
  }

  async function drainQueue() {
    if (state.speaking) return
    state.speaking = true
    state.phase = 'speaking'
    state.micMode = 'passive'
    state.userOverTtsFrames = 0
    trace(`drain start q=${state.queue.length} token=${state.playbackToken}`)
    keepCaptureOpen()
    void rpc('voice.turn', { event: 'speak' }).catch(function () {})
    const token = state.playbackToken
    state.ttsAbort = new AbortController()
    const signal = state.ttsAbort.signal
    while ((state.queue.length > 0 || state.currentSentence) && token === state.playbackToken) {
      while (state.playbackPaused && token === state.playbackToken) {
        await new Promise(function (resolve) {
          setTimeout(resolve, 40)
        })
      }
      if (token !== state.playbackToken) break
      if (!state.currentSentence) {
        state.currentSentence = state.queue.shift()
        state.playbackOffset = 0
        state.playbackBlob = null
        state.playbackBuffer = null
      }
      const sentence = state.currentSentence
      if (!sentence) break
      trace(`speak q=${state.queue.length} len=${sentence.length}`)
      if (!state.holdingTranscript) setStatus(state.queue.length > 0 ? `Voix… ${state.queue.length + 1} phrases` : 'Voix…')
      try {
        if (!state.playbackBlob) {
          const response = await fetch(`${config.service}/tts`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text: sentence,
              voice: config.voice,
              speed: config.speed,
              format: 'plain',
            }),
            signal: signal,
          })
          if (token !== state.playbackToken) break
          if (!response.ok) {
            trace(`tts http ${response.status}`)
            state.skipped = (state.skipped || 0) + 1
            state.currentSentence = null
            continue
          }
          state.playbackBlob = await response.blob()
        }
        if (state.playbackPaused) continue
        trace(`blob ${state.playbackBlob.size}`)
        await playBlob(state.playbackBlob, token)
        if (state.playbackPaused || token !== state.playbackToken) continue
        state.currentSentence = null
        state.playbackBlob = null
        state.playbackBuffer = null
        state.playbackOffset = 0
        trace('played')
      } catch (error) {
        if (token !== state.playbackToken || (error && error.name === 'AbortError')) break
        trace(`erreur tts: ${error && error.message ? error.message : error}`)
        state.skipped = (state.skipped || 0) + 1
        state.currentSentence = null
        state.playbackBlob = null
      }
    }
    trace(`drain end token=${token} cur=${state.playbackToken}`)
    if (token === state.playbackToken) {
      state.speaking = false
      state.ttsAbort = null
      void rpc('voice.turn', { event: 'speak-end' }).catch(function () {})
      resumeStandby()
      setStatus(state.conversation ? 'Parlez quand vous voulez' : 'Prêt')
    }
  }

  let audioCtx = null

  function unlockAudio() {
    try {
      if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)()
      }
      if (audioCtx.state === 'suspended') void audioCtx.resume()
    } catch (error) {
      audioCtx = null
    }
  }

  let waveformFrame = 0
  let waveformAnalyser = null
  const waveLevels = { mic: [], tts: [] }

  function signalRms(samples) {
    if (!samples || samples.length === 0) return 0
    let sum = 0
    for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index]
    return Math.sqrt(sum / samples.length)
  }

  function layoutHalf(el) {
    if (!el) return 0
    const width = Math.max(0, el.clientWidth)
    const count = Math.max(4, Math.floor((width + 2) / 4))
    if (el.childElementCount !== count) {
      el.innerHTML = new Array(count).fill('<span></span>').join('')
    }
    const gap = count > 1 ? Math.max(2, (width - count * 2) / (count - 1)) : 0
    el.style.gap = gap + 'px'
    return count
  }

  function paintHalf(el, key, live) {
    if (!el) return
    const count = layoutHalf(el)
    const values = waveLevels[key]
    while (values.length < count) values.unshift(0)
    while (values.length > count) values.shift()
    el.classList.toggle('live', Boolean(live))
    const bars = el.querySelectorAll('span')
    for (let index = 0; index < bars.length; index += 1) {
      const value = values[index] || 0
      bars[index].style.height = Math.max(2, Math.round(2 + value * 10)) + 'px'
    }
  }

  function layoutWaveform() {
    paintHalf(els.waveMic, 'mic', els.waveMic && els.waveMic.classList.contains('live'))
    paintHalf(els.waveTts, 'tts', els.waveTts && els.waveTts.classList.contains('live'))
  }

  function pushWaveLevel(key, level) {
    const el = key === 'mic' ? els.waveMic : els.waveTts
    if (!el) return
    const count = layoutHalf(el)
    waveLevels[key].push(Math.min(1, Math.max(0, level) * 7))
    while (waveLevels[key].length > count) waveLevels[key].shift()
    paintHalf(el, key, level > 0.008)
  }

  function ensureWaveformLoop() {
    if (waveformFrame) return
    const tick = function () {
      if (waveformAnalyser) {
        const samples = new Float32Array(waveformAnalyser.fftSize)
        waveformAnalyser.getFloatTimeDomainData(samples)
        ttsRmsNow = signalRms(samples)
        pushWaveLevel('tts', ttsRmsNow)
      } else {
        paintHalf(els.waveTts, 'tts', false)
      }
      if (waveformAnalyser) waveformFrame = requestAnimationFrame(tick)
      else waveformFrame = 0
    }
    waveformFrame = requestAnimationFrame(tick)
  }

  function pushMicWaveform(input) {
    pushWaveLevel('mic', signalRms(input))
  }

  function clearMicWaveform() {
    waveLevels.mic = []
    paintHalf(els.waveMic, 'mic', false)
  }

  function startWaveform(analyser) {
    waveformAnalyser = analyser
    ensureWaveformLoop()
  }

  function stopWaveform() {
    waveformAnalyser = null
    ttsRmsNow = 0
    waveLevels.tts = []
    paintHalf(els.waveTts, 'tts', false)
  }

  layoutWaveform()

  function playBlob(blob, token) {
    return new Promise(function (resolve) {
      const finish = function () {
        resolve()
      }
      unlockAudio()
      if (audioCtx && audioCtx.state === 'suspended') {
        setStatus('Son bloqué — clique une fois dans la page', true)
      }
      if (!audioCtx) {
        const url = URL.createObjectURL(blob)
        const audio = new Audio(url)
        state.audio = audio
        audio.onended = function () {
          URL.revokeObjectURL(url)
          stopWaveform()
          finish()
        }
        audio.onerror = function () {
          stopWaveform()
          finish()
        }
        audio.play().catch(function () {
          setStatus('Lecture bloquée par le navigateur — clique sur 🔊', true)
          finish()
        })
        return
      }
      blob
        .arrayBuffer()
        .then(function (buffer) {
          return audioCtx.decodeAudioData(buffer)
        })
        .then(function (decoded) {
          if (token !== state.playbackToken) {
            finish()
            return
          }
          if (audioCtx.state === 'suspended') audioCtx.resume()
          const source = audioCtx.createBufferSource()
          source.buffer = decoded
          const analyser = audioCtx.createAnalyser()
          analyser.fftSize = 1024
          source.connect(analyser)
          analyser.connect(audioCtx.destination)
          state.audio = source
          startWaveform(analyser)
          const guard = setInterval(function () {
            if (token !== state.playbackToken) {
              clearInterval(guard)
              try {
                source.stop()
              } catch (error) {
                /* ignore */
              }
              stopWaveform()
              finish()
            }
          }, 250)
          source.onended = function () {
            clearInterval(guard)
            stopWaveform()
            if (state.audio === source) state.audio = null
            finish()
          }
          const offset = Math.max(0, Math.min(decoded.duration, state.playbackOffset || 0))
          state.playbackBuffer = decoded
          state.playbackStartedAt = audioCtx.currentTime
          if (offset >= decoded.duration - 0.02) {
            stopWaveform()
            finish()
            return
          }
          source.start(0, offset)
        })
        .catch(function (error) {
          setStatus(`Lecture impossible : ${error.message || error}`, true)
          finish()
        })
    })
  }

  function messageText(message) {
    if (!message) return ''
    if (typeof message.content === 'string' && message.content.trim()) return message.content
    const parts = Array.isArray(message.segments) ? message.segments : Array.isArray(message.parts) ? message.parts : []
    return parts
      .filter(function (part) {
        return part && (part.type === 'text' || part.type === undefined) && typeof (part.content || part.text) === 'string'
      })
      .map(function (part) {
        return part.content || part.text
      })
      .join('\n')
      .trim()
  }

  async function speakReply(content) {
    if (!state.pluginEnabled || !state.ttsEnabled || !config.readReplies) {
      void rpc('voice.turn', { event: 'speak-end' }).catch(function () {})
      resumeStandby()
      return
    }
    let spoken = ''
    try {
      const prepared = await rpc('voice.prepareSpeech', { text: content })
      spoken = prepared && typeof prepared.text === 'string' ? prepared.text.trim() : ''
    } catch (error) {
      spoken = ''
    }
    if (!spoken || (state.ignoreCutoff && isCutoffPhrase(spoken))) {
      if (!state.speaking) {
        void rpc('voice.turn', { event: 'speak-end' }).catch(function () {})
        resumeStandby()
      }
      return
    }
    setStatus(spoken)
    els.status.title = spoken
    void rpc('voice.recordSpoken', { text: spoken })
    enqueue(spoken, true)
  }

  function scheduleReplyWatchdog() {
    if (state.replyTimer) clearTimeout(state.replyTimer)
    state.replyTimer = setTimeout(function () {
      if (!state.awaitingReply) return
      state.awaitingReply = false
      void rpc('voice.turn', { event: 'speak-end' }).catch(function () {})
      resumeStandby()
      setStatus('Pas de réponse — je réécoute')
    }, 120000)
  }

  function parentDocument() {
    try {
      if (window.parent && window.parent.document) return window.parent.document
    } catch (error) {
      /* keep own document */
    }
    return document
  }

  function lastAssistantFromDom() {
    const doc = parentDocument()
    const nodes = Array.from(doc.querySelectorAll('[data-message-id]'))
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      const node = nodes[index]
      const id = node.getAttribute('data-message-id') || ''
      if (!id) continue
      const clone = node.cloneNode(true)
      clone.querySelectorAll('pre, code, button, svg, [data-tool-call]').forEach(function (child) {
        child.remove()
      })
      const text = (clone.innerText || '').replace(/\s+/g, ' ').trim()
      if (text.length < 8) continue
      if (text.indexOf('system-reminder') >= 0) continue
      if (/system\s*prompt/i.test(text)) continue
      if (/^(Builder|Plan|Build) ·/.test(text)) continue
      if (state.lastSentText && text.slice(0, 24) === state.lastSentText.slice(0, 24)) continue
      return { id: id, text: text }
    }
    return null
  }

  async function pollDomReplies() {
    return
    if (!config.readReplies || !state.ttsEnabled) return
    if (state.speaking || state.busy) return
    if (state.detecting) {
      finishUtterance()
      return
    }
    const found = lastAssistantFromDom()
    if (!found) return
    if (state.spokenDomId === null) {
      state.spokenDomId = found.id
      return
    }
    if (state.spokenDomId === found.id) return
    state.spokenDomId = found.id
    state.awaitingReply = false
    if (state.replyTimer) clearTimeout(state.replyTimer)
    setStatus('Réponse écrite · voix dans un instant')
    await new Promise(function (resolve) {
      setTimeout(resolve, 1200)
    })
    await speakReply(found.text)
  }

  async function pollReplies() {
    return
    try {
      const result = await rpc('voice.replies', { since: state.replySince === null ? 0 : state.replySince })
      if (!result || !Array.isArray(result.items)) return
      if (state.replySince === null) {
        state.replySince = Number(result.cursor || 0)
        return
      }
      state.replySince = Number(result.cursor || state.replySince)
      if (result.items.length === 0) return
      if (!config.readReplies || !state.ttsEnabled) return
      if (state.speaking || state.busy) return
      if (state.detecting) {
        finishUtterance()
        return
      }
      for (const item of result.items) {
        const text = String(item.text || '')
        if (!text.trim()) continue
        if (state.lastSentText && text.trim() === state.lastSentText.trim()) continue
        state.awaitingReply = false
        if (state.replyTimer) clearTimeout(state.replyTimer)
        setStatus('Réponse écrite · voix dans un instant')
        await new Promise(function (resolve) {
          setTimeout(resolve, 1200)
        })
        if (item.spoken) enqueue(String(item.spoken), true)
        else await speakReply(text)
        break
      }
    } catch (error) {
      /* silent */
    }
  }

  async function pollSession() {
    if (!config.sessionId) return
    try {
      const response = await api(`/api/sessions/${config.sessionId}`)
      if (!response.ok) return
      const payload = await response.json()
      const session = payload.session || payload
      const messages = Array.isArray(payload.messages)
        ? payload.messages
        : Array.isArray(session.messages)
          ? session.messages
          : []
      const assistant = messages.filter(function (message) {
        return message.role === 'assistant' && messageText(message).trim().length > 0
      })
      const last = assistant[assistant.length - 1]
      if (
        last &&
        (state.phase === 'processing' || state.phase === 'capture') &&
        state.replySeenId !== last.id &&
        last.id !== state.lastAssistantId &&
        last.id !== state.spoken.id
      ) {
        state.replySeenId = last.id
        state.phase = 'reply'
        void rpc('voice.turn', { event: 'reply' }).catch(function () {})
      }
      if (last && last.isStreaming) return
      if (!state.primed) {
        state.primed = true
        state.lastAssistantId = last ? last.id : null
        if (last) state.spoken = { id: last.id, length: (last.content || '').length }
        return
      }
      if (!last) return

      const content = messageText(last)
      if (state.spoken.id === last.id) {
        state.spoken.length = content.length
        state.lastAssistantId = last.id
        return
      }

      if (state.pending.id !== last.id) {
        state.pending = { id: last.id, length: content.length, stable: 0 }
        return
      }
      if (state.pending.length !== content.length) {
        state.pending.length = content.length
        state.pending.stable = 0
        return
      }
      state.pending.stable += 1
      if (state.pending.stable < 2) return

      state.lastAssistantId = last.id
      state.spoken = { id: last.id, length: content.length }
      state.awaitingReply = false
      if (state.replyTimer) clearTimeout(state.replyTimer)
      if (state.pluginEnabled && config.readReplies && state.ttsEnabled) {
        setStatus(content.replace(/\s+/g, ' ').trim())
        await speakReply(content)
      } else {
        void rpc('voice.turn', { event: 'speak-end' }).catch(function () {})
        resumeStandby()
      }
    } catch (error) {
      /* silent polling failure */
    }
  }

  async function pollProgress() {
    return
    if (!config.progressNotes || !state.ttsEnabled) return
    if (state.detecting || state.recording || state.busy) return
    try {
      const result = await rpc('voice.progress', { since: state.cursor })
      if (!result || !Array.isArray(result.lines)) return
      state.cursor = Number(result.cursor || state.cursor)
      result.lines.forEach(function (line) {
        enqueue(line, false)
      })
    } catch (error) {
      /* silent */
    }
  }

  function readLastReply() {
    if (!config.sessionId || !state.ttsEnabled) return
    api(`/api/sessions/${config.sessionId}`)
      .then(function (response) {
        return response.ok ? response.json() : null
      })
      .then(function (payload) {
        if (!payload) return
        const session = payload.session || payload
        const messages = (session.messages || []).filter(function (message) {
          return message.role === 'assistant' && (message.content || '').trim().length > 0
        })
        const last = messages[messages.length - 1]
        if (!last) {
          setStatus('Aucune réponse')
          return
        }
        stopPlayback()
        void speakReply(last.content)
      })
      .catch(function () {
        setStatus('Lecture impossible', true)
      })
  }

  function matchesHotkey(event) {
    const parts = config.hotkey.toLowerCase().split('+').map(function (part) {
      return part.trim()
    })
    const needsCtrl = parts.indexOf('ctrl') >= 0
    const needsShift = parts.indexOf('shift') >= 0
    const needsAlt = parts.indexOf('alt') >= 0
    const key = parts.filter(function (part) {
      return part !== 'ctrl' && part !== 'shift' && part !== 'alt'
    })[0]
    if (needsCtrl !== (event.ctrlKey || event.metaKey)) return false
    if (needsShift !== event.shiftKey) return false
    if (needsAlt !== event.altKey) return false
    if (!key) return false
    const code = event.code ? event.code.toLowerCase() : ''
    return event.key.toLowerCase() === key || code === key || code === `key${key}`
  }

  async function toggleWakeFilter() {
    const next = !state.wakeWordEnabled
    try {
      const result = await rpc('voice.setWakeFilter', { value: next })
      state.wakeWordEnabled = result && typeof result.wakeWordEnabled === 'boolean' ? result.wakeWordEnabled : next
      config.wakeWordEnabled = state.wakeWordEnabled
      applyToggles()
      setStatus(state.wakeWordEnabled ? 'Filtre fox activé' : 'Filtre fox désactivé')
    } catch (error) {
      setStatus('Réglage impossible', true)
    }
  }

  function readServiceHealth() {
    return fetch(`${config.service}/health`)
      .then(function (response) {
        if (!response.ok) return { up: true, ready: false }
        return response.json().then(function (payload) {
          return { up: true, ready: Boolean(payload && payload.ready) }
        })
      })
      .catch(function () {
        return { up: false, ready: false }
      })
  }

  function applyServiceHealth(health) {
    state.serviceReady = Boolean(health && health.ready)
    state.serviceDown = !health || !health.up
    if (!state.powerLock) applyToggles()
  }

  function waitForService(expectReady) {
    const deadline = Date.now() + 45000
    return new Promise(function (resolve) {
      const tick = function () {
        void readServiceHealth().then(function (health) {
          applyServiceHealth(health)
          if (expectReady ? health.ready : !health.up) {
            resolve(true)
            return
          }
          if (Date.now() > deadline) {
            resolve(false)
            return
          }
          setTimeout(tick, 250)
        })
      }
      tick()
    })
  }

  async function togglePluginPower() {
    if (els.power && els.power.disabled) return
    if (state.speaking || state.queue.length > 0 || state.playbackPaused || state.barge) {
      interruptSpeech()
    }
    const action = state.pluginEnabled ? 'stop' : 'start'
    state.powerLock = true
    applyToggles()
    try {
      const result = await rpc('voice.plugin', { action })
      if (result && result.ok === false) {
        setStatus(action === 'stop' ? 'Arrêt impossible' : 'Relance impossible', true)
        return
      }
      const settled = await waitForService(action === 'start')
      if (!settled) {
        setStatus(action === 'stop' ? 'Arrêt non confirmé' : 'Service pas encore prêt', true)
        return
      }
      state.pluginEnabled = action === 'start'
      applyToggles()
      setStatus(state.pluginEnabled ? 'Plugin relancé' : 'Plugin arrêté')
      if (state.pluginEnabled && state.sttEnabled) void startStandby()
    } catch (error) {
      setStatus(action === 'stop' ? 'Arrêt impossible' : 'Relance impossible', true)
    } finally {
      const health = await readServiceHealth()
      applyServiceHealth(health)
      const stable = health.ready || !health.up
      state.powerLock = !stable
      if (!health.up) state.pluginEnabled = false
      if (health.ready) state.pluginEnabled = true
      applyToggles()
      if (!stable) schedulePowerUnlock()
    }
  }

  function schedulePowerUnlock() {
    if (state.powerUnlockTimer) return
    state.powerUnlockTimer = setTimeout(function () {
      state.powerUnlockTimer = null
      void readServiceHealth().then(function (health) {
        applyServiceHealth(health)
        const stable = health.ready || !health.up
        state.powerLock = !stable
        if (!health.up) state.pluginEnabled = false
        if (health.ready) state.pluginEnabled = true
        applyToggles()
        if (!stable) schedulePowerUnlock()
      })
    }, 400)
  }

  async function toggleRecognition() {
    if (!state.pluginEnabled) {
      setStatus('Plugin arrêté')
      return
    }
    const next = !state.sttEnabled
    try {
      await rpc('voice.setToggle', { target: 'stt', value: next })
      await rpc('voice.setToggle', { target: 'conversation', value: next })
      state.paused = false
      setToggles(next, state.ttsEnabled, next)
      if (next) {
        setStatus('Micro activé')
        void startStandby()
      } else {
        armCutoffGuard()
        state.detecting = false
        state.buffer = []
        state.ring = []
        stopStandby()
        setStatus('Micro coupé')
      }
    } catch (error) {
      setStatus('Basculement impossible', true)
    }
  }

  async function toggleSynthesis() {
    if (!state.pluginEnabled) {
      setStatus('Plugin arrêté')
      return
    }
    const next = !state.ttsEnabled
    try {
      await rpc('voice.setToggle', { target: 'tts', value: next })
      setToggles(state.sttEnabled, next, state.conversation)
      if (!next) stopPlayback()
      setStatus(next ? 'Voix activée' : 'Voix coupée')
    } catch (error) {
      setStatus('Basculement impossible', true)
    }
  }

  els.mic.addEventListener('click', function () {
    void toggleRecognition()
  })

  els.speaker.addEventListener('click', function () {
    void toggleSynthesis()
  })

  if (els.power) {
    els.power.addEventListener('click', function () {
      void togglePluginPower()
    })
  }

  if (els.fox) {
    els.fox.addEventListener('click', function () {
      void toggleWakeFilter()
    })
  }

  config.voice = normalizeVoice(config.voice)
  syncVoiceSelect()
  if (els.voiceSelect) {
    els.voiceSelect.addEventListener('change', function () {
      const next = normalizeVoice(els.voiceSelect.value)
      config.voice = next
      syncVoiceSelect()
      void api(`/api/plugins/${PLUGIN_ID}/settings?scope=global`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ values: { voice: next }, scope: 'global' }),
      }).catch(function () {})
      setStatus('Voix : ' + els.voiceSelect.options[els.voiceSelect.selectedIndex].text)
    })
  }

  function firstGesture() {
    unlockAudio()
  }

  try {
    const doc = window.parent && window.parent.document ? window.parent.document : document
    doc.addEventListener('pointerdown', firstGesture, { once: true })
    doc.addEventListener('keydown', firstGesture, { once: true })
  } catch (error) {
    document.addEventListener('pointerdown', firstGesture, { once: true })
  }

  try {
    const target = window.parent && window.parent.document ? window.parent.document : document
    target.addEventListener('keydown', function (event) {
      if (!matchesHotkey(event) || !state.sttEnabled) return
      event.preventDefault()
      if (state.recording) void stopRecording(true)
      else void startRecording()
    })
  } catch (error) {
    /* keep the iframe usable without parent access */
  }

  void readServiceHealth().then(function (health) {
    applyServiceHealth(health)
    state.powerLock = false
    applyToggles()
    if (health.ready) setStatus('Prêt · GPU')
    else if (health.up) setStatus('Démarrage du moteur…')
    else setStatus('Service vocal hors ligne', true)
  })

  window.__openfoxVoice = function () {
    return {
      standby: state.standby,
      detecting: state.detecting,
      speaking: state.speaking,
      barge: state.barge,
      playbackPaused: state.playbackPaused,
      micOpen: state.micOpen,
      micMode: state.micMode,
      muted: state.muted,
      busy: state.busy,
      conversation: state.conversation,
      sttEnabled: state.sttEnabled,
      ttsEnabled: state.ttsEnabled,
      noiseFloor: state.noiseFloor,
      peak: state.peak,
      audio: audioCtx ? audioCtx.state : 'none',
      queue: state.queue.length,
      token: state.playbackToken,
      events: state.events.slice(-12),
    }
  }

  state.paused = false
  applyToggles()
  if (state.conversation) scheduleListen(600)
  setInterval(pollSession, 500)
  setInterval(pollReplies, 700)
  setInterval(pollDomReplies, 900)
  void pollReplies()
  void pollDomReplies()
  setInterval(pollProgress, 1500)
  setInterval(pollState, 4000)
  setInterval(function () {
    void rpc('voice.heartbeat', {}).catch(function () {})
  }, 5000)
  void rpc('voice.heartbeat', {}).catch(function () {})
  void pollSession()
})()
