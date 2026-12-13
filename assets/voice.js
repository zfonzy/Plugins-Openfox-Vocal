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
    read: document.getElementById('read'),
    stop: document.getElementById('stop'),
    toggleStt: document.getElementById('toggle-stt'),
    toggleTts: document.getElementById('toggle-tts'),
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
    audio: null,
    queue: [],
    playbackToken: 0,
    primed: false,
    sttEnabled: true,
    ttsEnabled: true,
    wave: [],
    timerHandle: null,
  }

  const WAVE_BARS = 24
  state.wave = new Array(WAVE_BARS).fill(0)
  els.meter.innerHTML = new Array(WAVE_BARS).fill('<span></span>').join('')

  state.sttEnabled = config.sttEnabled
  state.ttsEnabled = config.ttsEnabled

  function applyToggles() {
    els.toggleStt.setAttribute('aria-pressed', String(state.sttEnabled))
    els.toggleTts.setAttribute('aria-pressed', String(state.ttsEnabled))
    els.mic.disabled = !state.sttEnabled
    els.mic.title = state.sttEnabled ? 'Dicter (Ctrl+Shift+Espace)' : 'Dictée désactivée'
    els.read.disabled = !state.ttsEnabled
    if (!state.sttEnabled && state.recording) void stopRecording(false)
    if (!state.ttsEnabled && (state.speaking || state.queue.length > 0)) stopPlayback()
  }

  function setToggles(sttEnabled, ttsEnabled) {
    if (sttEnabled === state.sttEnabled && ttsEnabled === state.ttsEnabled) return
    state.sttEnabled = sttEnabled
    state.ttsEnabled = ttsEnabled
    applyToggles()
  }

  async function toggleModule(target) {
    try {
      const result = await rpc('voice.setToggle', { target: target, value: 'toggle' })
      setToggles(result.sttEnabled, result.ttsEnabled)
      setStatus(target === 'stt'
        ? (result.sttEnabled ? 'Dictée activée' : 'Dictée désactivée')
        : (result.ttsEnabled ? 'Lecture activée' : 'Lecture désactivée'))
    } catch (error) {
      setStatus('Basculement impossible', true)
    }
  }

  async function pollState() {
    try {
      const result = await rpc('voice.state')
      if (!result) return
      setToggles(result.sttEnabled, result.ttsEnabled)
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
    let offset = 44
    for (let index = 0; index < samples.length; index += 1) {
      const value = Math.max(-1, Math.min(1, samples[index]))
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
      state.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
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
      if (rms > 0.012) {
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
      setStatus('Prêt')
      return
    }
    const merged = downsample(mergeChunks(chunks), state.sampleRate || TARGET_RATE)
    resetMeter()
    await transcribeAudio(encodeWav(merged, TARGET_RATE))
  }

  async function transcribeAudio(blob) {
    if (!state.speechDetected) {
      setStatus('Rien entendu')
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
        setStatus('Transcription vide')
        return
      }
      await deliverTranscript(text)
      setStatus(`Dictée · ${payload.latency_ms} ms`)
    } catch (error) {
      setStatus('Service vocal injoignable', true)
    } finally {
      state.busy = false
    }
  }

  async function deliverTranscript(text) {
    if (config.autoSend && config.sessionId) {
      const response = await api(`/api/sessions/${config.sessionId}/message`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: text }),
      })
      if (response.ok) return
    }
    if (insertIntoComposer(text)) return
    setStatus('Champ de saisie introuvable', true)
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
    state.playbackToken += 1
    state.queue = []
    if (state.audio) {
      state.audio.pause()
      state.audio.src = ''
      state.audio = null
    }
    state.speaking = false
    els.read.classList.remove('active')
    setStatus('Prêt')
  }

  function enqueue(text, priority) {
    if (!text) return
    const sentences = splitSentences(text)
    if (priority) state.queue.unshift.apply(state.queue, sentences.reverse())
    else state.queue.push.apply(state.queue, sentences)
    void drainQueue()
  }

  async function drainQueue() {
    if (state.speaking) return
    state.speaking = true
    const token = state.playbackToken
    els.read.classList.add('active')
    while (state.queue.length > 0 && token === state.playbackToken) {
      const sentence = state.queue.shift()
      setStatus('Lecture…')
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
        if (!response.ok) continue
        const blob = await response.blob()
        await playBlob(blob, token)
      } catch (error) {
        setStatus('Synthèse indisponible', true)
        break
      }
    }
    if (token === state.playbackToken) {
      state.speaking = false
      els.read.classList.remove('active')
      setStatus('Prêt')
    }
  }

  function playBlob(blob, token) {
    return new Promise(function (resolve) {
      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      state.audio = audio
      const finish = function () {
        URL.revokeObjectURL(url)
        if (state.audio === audio) state.audio = null
        resolve()
      }
      audio.onended = finish
      audio.onerror = finish
      audio.play().catch(finish)
      const guard = setInterval(function () {
        if (token !== state.playbackToken) {
          clearInterval(guard)
          try {
            audio.pause()
          } catch (error) {
            /* ignore */
          }
          finish()
        }
      }, 250)
    })
  }

  async function speakReply(content) {
    const summary = config.readMode === 'summary' ? extractSpokenSummary(content) || fallbackSummary(content) : null
    if (config.readMode === 'summary') {
      if (summary) enqueue(summary, true)
      return
    }
    try {
      const response = await fetch(`${config.service}/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: content,
          voice: config.voice,
          speed: config.speed,
          format: 'markdown',
          options: { read_code: config.readCode },
        }),
      })
      if (!response.ok) return
      const blob = await response.blob()
      state.speaking = true
      els.read.classList.add('active')
      await playBlob(blob, state.playbackToken)
      state.speaking = false
      els.read.classList.remove('active')
      setStatus('Prêt')
    } catch (error) {
      setStatus('Synthèse indisponible', true)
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
        return
      }
      if (!last) return
      if (last.id === state.lastAssistantId) return
      state.lastAssistantId = last.id
      if (config.readReplies && state.ttsEnabled) await speakReply(last.content)
    } catch (error) {
      /* silent polling failure */
    }
  }

  async function pollProgress() {
    if (!config.progressNotes || !state.ttsEnabled) return
    try {
      const result = await rpc('voice.progress', { since: state.cursor })
      if (!result || !Array.isArray(result.lines)) return
      state.cursor = Number(result.cursor || state.cursor)
      if (state.speaking || state.recording || state.busy) return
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

  els.mic.addEventListener('click', function () {
    if (state.recording) void stopRecording(true)
    else void startRecording()
  })

  els.stop.addEventListener('click', function () {
    if (state.recording) void stopRecording(false)
    stopPlayback()
  })

  els.read.addEventListener('click', function () {
    readLastReply()
  })

  els.toggleStt.addEventListener('click', function () {
    void toggleModule('stt')
  })

  els.toggleTts.addEventListener('click', function () {
    void toggleModule('tts')
  })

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

  applyToggles()
  setInterval(pollSession, 1200)
  setInterval(pollProgress, 1500)
  setInterval(pollState, 4000)
  void pollSession()
})()
