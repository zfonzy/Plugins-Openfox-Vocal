;(function () {
  'use strict'

  const params = new URLSearchParams(window.location.search)
  const config = {
    sessionId: params.get('session') || '',
    service: (params.get('service') || 'http://127.0.0.1:8791').replace(/\/+$/, ''),
    language: params.get('language') || 'fr',
    voice: params.get('voice') || 'ff_siwis',
    speed: Number(params.get('speed') || '1') || 1,
    autoSend: params.get('autosend') === '1',
    readReplies: params.get('read') === '1',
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
    wakeWord: (params.get('wake') || '').toLowerCase(),
    inputDevice: params.get('mic') || '',
  }

  const TOKEN = window.localStorage.getItem('openfox_token') || ''
  const PLUGIN_ID = 'openfox-voice'
  const TARGET_RATE = 16000

  const els = {
    bar: document.getElementById('bar'),
    mic: document.getElementById('mic'),
    meter: document.getElementById('meter'),
    timer: document.getElementById('timer'),
    timerValue: document.getElementById('timer-value'),
    status: document.getElementById('status'),
    level: document.getElementById('level'),
    speaker: document.getElementById('speaker'),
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
    awaitingReply: false,
    replySince: null,
    spokenDomId: null,
    lastSentText: '',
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
  }

  const WAVE_BARS = 24
  state.wave = new Array(WAVE_BARS).fill(0)
  els.meter.innerHTML = new Array(WAVE_BARS).fill('<span></span>').join('')

  state.sttEnabled = config.sttEnabled
  state.ttsEnabled = config.ttsEnabled
  state.conversation = config.conversation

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

  function setToggles(sttEnabled, ttsEnabled, conversation) {
    const nextConversation = conversation === undefined ? state.conversation : conversation
    if (
      sttEnabled === state.sttEnabled &&
      ttsEnabled === state.ttsEnabled &&
      nextConversation === state.conversation
    ) {
      return
    }
    state.sttEnabled = sttEnabled
    state.ttsEnabled = ttsEnabled
    state.conversation = nextConversation
    applyToggles()
    if (state.conversation) scheduleListen(400)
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
    els.mic.classList.add('active')
    setStatus('Parlez quand vous voulez')
  }

  function muteCapture() {
    if (!state.standby || state.muted || !state.source) return
    try {
      state.source.disconnect(state.processor)
    } catch (error) {
      /* already disconnected */
    }
    state.muted = true
    state.ring.length = 0
    state.buffer = []
    state.detecting = false
    els.meter.classList.remove('live')
    stopTimer()
    resetMeter()
  }

  function unmuteCapture() {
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

  function stopStandby() {
    if (!state.standby) return
    state.standby = false
    state.detecting = false
    state.muted = false
    state.source = null
    els.mic.classList.remove('active')
    els.meter.classList.remove('live')
    stopTimer()
    resetMeter()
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

  function onStandbyFrame(input) {
    if (!state.standby) return
    const copy = new Float32Array(input.length)
    copy.set(input)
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

    if (state.speaking || state.busy || state.muted) {
      state.ring.length = 0
      return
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
    const voiceThreshold = Math.max(state.noiseFloor * 1.25 * sensitivity, 0.005)
    const silenceThreshold = Math.max(state.noiseFloor * 1.05 * sensitivity, state.speechPeak * 0.08)

    if (rms > voiceThreshold) {
      state.quietFrames = 0
      if (!state.detecting) {
        state.detecting = true
        state.buffer = state.ring.slice()
        state.startedAt = now
        state.speechPeak = rms
        state.speechFrames = 1
        els.meter.classList.add('live')
        startTimer()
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
    els.meter.classList.remove('live')
    stopTimer()
    const chunks = state.buffer
    state.buffer = []
    state.ring = []
    resetMeter()
    if (chunks.length < 2 || (state.speechFrames || 0) < 3) {
      trace(`ignoré: trop court (${state.speechFrames || 0} trames)`)
      state.speechFrames = 0
      setStatus('Parlez quand vous voulez')
      return
    }
    state.speechFrames = 0
    const merged = downsample(mergeChunks(chunks), state.sampleRate || TARGET_RATE)
    state.speechDetected = true
    void transcribeAudio(encodeWav(merged, TARGET_RATE))
  }

  async function toggleModule(target) {
    try {
      const result = await rpc('voice.setToggle', { target: target, value: 'toggle' })
      setToggles(result.sttEnabled, result.ttsEnabled, result.conversation)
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
      setToggles(result.sttEnabled, result.ttsEnabled, result.conversation)
      if (result.settings) {
        config.voice = result.settings.voice || config.voice
        config.speed = Number(result.settings.speed) || config.speed
        config.autoSend = Boolean(result.settings.autoSend)
        config.readReplies = Boolean(result.settings.readReplies)
        config.readMode = result.settings.readMode === 'full' ? 'full' : 'summary'
        config.readCode = Boolean(result.settings.readCode)
        config.progressNotes = Boolean(result.settings.progressNotes)
        config.language = result.settings.language || config.language
        config.inputDevice = result.settings.inputDevice || ''
        config.sensitivity = String(result.settings.sensitivity || '1')
        config.wakeWord = String(result.settings.wakeWord || '').toLowerCase()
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
    const bars = els.meter.querySelectorAll('span')
    for (let index = 0; index < bars.length; index += 1) {
      const value = state.wave[index] || 0
      bars[index].style.height = Math.max(2, Math.round(2 + value * 20)) + 'px'
    }
  }

  function resetMeter() {
    els.meter.classList.remove('live')
    state.wave = new Array(WAVE_BARS).fill(0)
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
    els.meter.classList.add('live')
    startTimer()
    setStatus('Enregistrement…')

    state.processor.onaudioprocess = function (event) {
      const input = event.inputBuffer.getChannelData(0)
      const copy = new Float32Array(input.length)
      copy.set(input)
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
    els.meter.classList.remove('live')
    stopTimer()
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

  async function transcribeAudio(blob) {
    if (!state.speechDetected) {
      setStatus(`Aucun son détecté (max ${state.peak.toFixed(3)}) — vérifie le micro`, true)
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
        setStatus(state.conversation ? 'Parlez quand vous voulez' : 'Transcription vide')
        if (state.conversation) scheduleListen(500)
        return
      }
      const mode = await deliverTranscript(text)
      const sessionTag = config.sessionId ? config.sessionId.slice(0, 8) : 'aucune'
      if (mode === 'ignored') return
      if (mode === 'sent') {
        state.awaitingReply = true
        state.awaitingSince = Date.now()
        muteCapture()
        setStatus(`Envoyé · j’attends la réponse`)
        scheduleReplyWatchdog()
      } else if (mode === 'inserted') {
        setStatus(`Texte placé dans le champ · ${payload.latency_ms} ms`)
        if (state.conversation) scheduleListen(800)
      } else {
        setStatus(`Envoi impossible (${mode}) — texte placé dans le champ`, true)
        if (state.conversation) scheduleListen(2000)
      }
    } catch (error) {
      setStatus('Service vocal injoignable', true)
      if (state.conversation) scheduleListen(2500)
    } finally {
      state.busy = false
    }
  }

  function stripWakeWord(text) {
    if (!config.wakeWord) return { accepted: true, text: text }
    const normalized = text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (normalized.indexOf(config.wakeWord) < 0) {
      return { accepted: false, text: text }
    }
    const pattern = new RegExp(`^\\s*(hey |ok |salut )?${config.wakeWord}[,\\s]*`, 'i')
    return { accepted: true, text: text.replace(pattern, '').trim() || text }
  }

  async function deliverTranscript(text) {
    const gated = stripWakeWord(text)
    if (!gated.accepted) {
      trace(`ignoré: mot d'activation absent`)
      setStatus(`Ignoré (dis « ${config.wakeWord} » d’abord) · ${text.slice(0, 40)}`)
      state.awaitingReply = false
      unmuteCapture()
      if (state.conversation) scheduleListen(400)
      return 'ignored'
    }
    text = gated.text
    state.lastSentText = text
    if (config.autoSend && config.sessionId) {
      try {
        const response = await api(`/api/sessions/${config.sessionId}/message`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: text }),
        })
        if (response.ok) return 'sent'
        if (insertIntoComposer(text)) return `http${response.status}`
      } catch (error) {
        if (insertIntoComposer(text)) return 'reseau'
      }
    }
    if (insertIntoComposer(text)) return 'inserted'
    return 'echec'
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

  function stopPlayback() {
    trace('stopPlayback')
    state.playbackToken += 1
    state.queue = []
    unmuteCapture()
    if (state.audio) {
      try {
        if (state.audio.stop) state.audio.stop()
        else state.audio.pause()
      } catch (error) {
        /* ignore */
      }
      state.audio = null
    }
    state.speaking = false
    setStatus(state.conversation ? 'Parlez quand vous voulez' : 'Prêt')
  }

  function enqueue(text, priority) {
    if (!text) return
    const sentences = splitSentences(text)
    if (priority) state.queue = sentences.concat(state.queue)
    else state.queue = state.queue.concat(sentences)
    void drainQueue()
  }

  async function drainQueue() {
    if (state.speaking) return
    state.speaking = true
    trace(`drain start q=${state.queue.length} token=${state.playbackToken}`)
    muteCapture()
    const token = state.playbackToken
    while (state.queue.length > 0 && token === state.playbackToken) {
      const sentence = state.queue.shift()
      trace(`speak q=${state.queue.length} len=${sentence.length}`)
      setStatus(state.queue.length > 0 ? `Voix… ${state.queue.length + 1} phrases` : 'Voix…')
      try {
        const response = await fetch(`${config.service}/tts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: sentence,
            voice: config.voice,
            speed: config.speed,
            format: 'plain',
          }),
        })
        if (!response.ok) {
          trace(`tts http ${response.status}`)
          state.skipped = (state.skipped || 0) + 1
          continue
        }
        const blob = await response.blob()
        trace(`blob ${blob.size}`)
        await playBlob(blob, token)
        trace('played')
      } catch (error) {
        trace(`erreur tts: ${error && error.message ? error.message : error}`)
        state.skipped = (state.skipped || 0) + 1
        continue
      }
    }
    trace(`drain end token=${token} cur=${state.playbackToken}`)
    if (token === state.playbackToken) {
      state.speaking = false
      unmuteCapture()
      if (state.conversation && state.standby) {
        setStatus('Parlez quand vous voulez')
      } else {
        setStatus(state.conversation ? 'Parlez quand vous voulez' : 'Prêt')
        if (state.conversation) scheduleListen(500)
      }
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
          finish()
        }
        audio.onerror = finish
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
          if (audioCtx.state === 'suspended') audioCtx.resume()
          const source = audioCtx.createBufferSource()
          source.buffer = decoded
          source.connect(audioCtx.destination)
          state.audio = source
          const guard = setInterval(function () {
            if (token !== state.playbackToken) {
              clearInterval(guard)
              try {
                source.stop()
              } catch (error) {
                /* ignore */
              }
              finish()
            }
          }, 250)
          source.onended = function () {
            clearInterval(guard)
            if (state.audio === source) state.audio = null
            finish()
          }
          source.start()
        })
        .catch(function (error) {
          setStatus(`Lecture impossible : ${error.message || error}`, true)
          finish()
        })
    })
  }

  async function speakReply(content) {
    if (config.readMode === 'summary') {
      const summary = extractSpokenSummary(content) || fallbackSummary(content)
      if (summary) enqueue(summary, true)
      return
    }
    try {
      const response = await fetch(`${config.service}/render`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: content,
          format: 'markdown',
          options: { read_code: config.readCode },
        }),
      })
      if (!response.ok) return
      const payload = await response.json()
      const spoken = (payload.spoken || '').trim()
      if (!spoken) return
      setStatus(`Voix · ${spoken.length} caractères`)
      els.status.title = spoken
      void rpc('voice.recordSpoken', { text: spoken })
      enqueue(spoken, true)
    } catch (error) {
      setStatus('Voix indisponible', true)
    }
  }

  function scheduleReplyWatchdog() {
    if (state.replyTimer) clearTimeout(state.replyTimer)
    state.replyTimer = setTimeout(function () {
      if (!state.awaitingReply) return
      state.awaitingReply = false
      unmuteCapture()
      setStatus('Pas de réponse — je réécoute')
      if (state.conversation) scheduleListen(800)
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
      if (/^(Builder|Plan|Build) ·/.test(text)) continue
      if (state.lastSentText && text.slice(0, 24) === state.lastSentText.slice(0, 24)) continue
      return { id: id, text: text }
    }
    return null
  }

  async function pollDomReplies() {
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
        await speakReply(text)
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
      const messages = Array.isArray(session.messages) ? session.messages : []
      const assistant = messages.filter(function (message) {
        return message.role === 'assistant' && !message.isStreaming && (message.content || '').trim().length > 0
      })
      const last = assistant[assistant.length - 1]
      if (!state.primed) {
        state.primed = true
        state.lastAssistantId = last ? last.id : null
        if (last) state.spoken = { id: last.id, length: (last.content || '').length }
        return
      }
      if (!last) return

      const content = last.content || ''
      if (state.spoken.id === last.id) {
        if (content.length > state.spoken.length + 40) {
          const delta = content.slice(state.spoken.length)
          state.spoken.length = content.length
          state.lastAssistantId = last.id
          if (config.readReplies && state.ttsEnabled) {
            await speakReply(delta)
          }
        }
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
      if (config.readReplies && state.ttsEnabled) {
        setStatus('Réponse écrite · voix dans un instant')
        await new Promise(function (resolve) {
          setTimeout(resolve, 1500)
        })
        await speakReply(content)
      } else if (state.conversation) {
        scheduleListen(600)
      }
    } catch (error) {
      /* silent polling failure */
    }
  }

  async function pollProgress() {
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

  async function toggleRecognition() {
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
        stopStandby()
        stopPlayback()
        setStatus('Micro coupé')
      }
    } catch (error) {
      setStatus('Basculement impossible', true)
    }
  }

  async function toggleSynthesis() {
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

  fetch(`${config.service}/health`)
    .then(function (response) {
      return response.ok ? response.json() : null
    })
    .then(function (payload) {
      if (payload && payload.ready) {
        setStatus('Prêt · GPU')
      } else if (payload && payload.ok) {
        setStatus('Démarrage du moteur…')
      } else {
        setStatus('Service vocal hors ligne', true)
      }
    })
    .catch(function () {
      setStatus('Service vocal hors ligne', true)
    })

  window.__openfoxVoice = function () {
    return {
      standby: state.standby,
      detecting: state.detecting,
      speaking: state.speaking,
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
