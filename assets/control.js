;(function () {
  'use strict'

  const PLUGIN_ID = 'openfox-voice'
  const TOKEN = window.localStorage.getItem('openfox_token') || ''

  const els = {
    badge: document.getElementById('badge'),
    stt: document.getElementById('toggle-stt'),
    tts: document.getElementById('toggle-tts'),
    conv: document.getElementById('toggle-conv'),
    svcState: document.getElementById('svc-state'),
    svcGpu: document.getElementById('svc-gpu'),
    svcStt: document.getElementById('svc-stt'),
    svcTts: document.getElementById('svc-tts'),
    svcStart: document.getElementById('svc-start'),
    svcRestart: document.getElementById('svc-restart'),
    svcStop: document.getElementById('svc-stop'),
    svcRefresh: document.getElementById('svc-refresh'),
    svcLog: document.getElementById('svc-log'),
    mic: document.getElementById('set-mic'),
    voice: document.getElementById('set-voice'),
    speed: document.getElementById('set-speed'),
    readMode: document.getElementById('set-readmode'),
    autoSend: document.getElementById('set-autosend'),
    save: document.getElementById('save'),
    saveState: document.getElementById('save-state'),
    spokenMeta: document.getElementById('spoken-meta'),
    spokenText: document.getElementById('spoken-text'),
    spokenReplay: document.getElementById('spoken-replay'),
    spokenRefresh: document.getElementById('spoken-refresh'),
    testTts: document.getElementById('test-tts'),
    testStt: document.getElementById('test-stt'),
    testOut: document.getElementById('test-out'),
  }

  const state = {
    settings: null,
    toggles: { sttEnabled: true, ttsEnabled: true, conversation: false },
    recording: false,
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
    if (!response.ok) throw new Error(`rpc ${method} (${response.status})`)
    const payload = await response.json()
    return payload.result
  }

  function setBadge(text, tone) {
    els.badge.textContent = text
    els.badge.classList.toggle('on', tone === 'on')
    els.badge.classList.toggle('off', tone === 'off')
  }

  function renderToggles() {
    els.stt.setAttribute('aria-checked', String(state.toggles.sttEnabled))
    els.tts.setAttribute('aria-checked', String(state.toggles.ttsEnabled))
    els.conv.setAttribute('aria-checked', String(state.toggles.conversation))
    if (!state.toggles.sttEnabled && !state.toggles.ttsEnabled) setBadge('Tout désactivé', 'off')
  }

  function renderService(health) {
    const online = Boolean(health && health.ok && health.reachable)
    els.svcState.textContent = online
      ? health.ready
        ? 'en ligne · prêt'
        : 'en ligne · démarrage du moteur'
      : 'hors ligne'
    els.svcState.style.color = online ? 'var(--success)' : 'var(--danger)'
    els.svcGpu.textContent = health?.gpu || '—'
    els.svcStt.textContent = health?.stt
      ? `${health.stt.model || '?'} · ${health.stt.device || '?'} · ${health.stt.ready ? 'chargé' : 'chargement'}`
      : '—'
    els.svcTts.textContent = health?.tts
      ? `${health.tts.voice || '?'} · ${health.tts.device || '?'} · ${health.tts.ready ? 'chargé' : 'chargement'}`
      : '—'
    if (online && health.ready) setBadge('Moteur prêt', 'on')
    else if (online) setBadge('Démarrage…', 'on')
    else setBadge('Service arrêté', 'off')
  }

  async function refresh() {
    try {
      const result = await rpc('voice.state')
      state.toggles = {
        sttEnabled: result.sttEnabled,
        ttsEnabled: result.ttsEnabled,
        conversation: result.conversation,
      }
      renderToggles()
      renderService(result.health)
      if (!state.settings) {
        state.settings = result.settings
        els.voice.value = result.settings.voice
        els.speed.value = String(result.settings.speed)
        els.readMode.value = result.settings.readMode
        void loadMicrophones(result.settings.inputDevice || '')
        els.autoSend.value = result.settings.autoSend ? '1' : '0'
      }
      return result
    } catch (error) {
      setBadge('Plugin indisponible', 'off')
      renderService(null)
      return null
    }
  }

  async function toggle(target) {
    try {
      const result = await rpc('voice.setToggle', { target, value: 'toggle' })
      state.toggles = {
        sttEnabled: result.sttEnabled,
        ttsEnabled: result.ttsEnabled,
        conversation: result.conversation,
      }
      renderToggles()
      const labels = {
        stt: state.toggles.sttEnabled ? 'Dictée activée' : 'Dictée coupée',
        tts: state.toggles.ttsEnabled ? 'Lecture activée' : 'Lecture coupée',
        conversation: state.toggles.conversation ? 'Veille activée' : 'Veille coupée',
      }
      setBadge(labels[target] || 'Mis à jour', 'on')
      await refresh()
    } catch (error) {
      setBadge('Échec du basculement', 'off')
    }
  }

  async function serviceAction(action) {
    els.svcLog.hidden = false
    els.svcLog.textContent = `${action}…`
    try {
      const result = await rpc('voice.service', { action })
      els.svcLog.textContent = result.output || `${action}: ${result.ok ? 'ok' : 'échec'}`
      await new Promise(function (resolve) {
        setTimeout(resolve, action === 'stop' ? 800 : 3000)
      })
      await refresh()
    } catch (error) {
      els.svcLog.textContent = String(error)
    }
  }

  async function saveSettings() {
    const values = {
      inputDevice: els.mic.value || '',
      voice: els.voice.value.trim() || 'ff_siwis',
      speed: Number(els.speed.value) || 1,
      readMode: els.readMode.value,
      autoSend: els.autoSend.value === '1',
    }
    els.saveState.textContent = 'Enregistrement…'
    try {
      const response = await api(`/api/plugins/${PLUGIN_ID}/settings?scope=global`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ values, scope: 'global' }),
      })
      els.saveState.textContent = response.ok ? 'Enregistré' : `Échec (${response.status})`
      state.settings = Object.assign({}, state.settings, values)
    } catch (error) {
      els.saveState.textContent = 'Échec réseau'
    }
  }

  async function loadMicrophones(selected) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const inputs = devices.filter(function (device) {
        return device.kind === 'audioinput'
      })
      els.mic.innerHTML = '<option value="">Micro par défaut</option>'
      inputs.forEach(function (device, index) {
        const option = document.createElement('option')
        option.value = device.deviceId
        option.textContent = device.label || `Micro ${index + 1}`
        els.mic.appendChild(option)
      })
      if (selected) els.mic.value = selected
    } catch (error) {
      /* enumeration requires permission */
    }
  }

  async function loadSpoken() {
    try {
      const result = await rpc('voice.lastSpoken')
      const text = (result && result.text) || ''
      if (!text) {
        els.spokenText.textContent = 'Aucune lecture pour l’instant.'
        els.spokenMeta.textContent = '—'
        return
      }
      els.spokenText.textContent = text
      const when = result.at ? new Date(result.at).toLocaleTimeString('fr-FR') : ''
      els.spokenMeta.textContent = `${text.length} caractères${when ? ' · ' + when : ''}`
      els.spokenReplay.disabled = false
    } catch (error) {
      els.spokenText.textContent = 'Indisponible.'
    }
  }

  async function replaySpoken() {
    const text = els.spokenText.textContent || ''
    if (!text || text === 'Aucune lecture pour l’instant.') return
    try {
      const response = await fetch(`${serviceUrl()}/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, format: 'plain', voice: els.voice.value.trim() || undefined }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      const audio = new Audio(URL.createObjectURL(blob))
      await audio.play().catch(function () {})
    } catch (error) {
      els.testOut.textContent = `Relecture impossible : ${error.message || error}`
    }
  }

  function serviceUrl() {
    return (state.settings && state.settings.serviceUrl) || 'http://127.0.0.1:8791'
  }

  async function testVoice() {
    els.testOut.textContent = 'Synthèse…'
    try {
      const response = await fetch(`${serviceUrl()}/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'Bonjour, la voix locale fonctionne correctement.',
          voice: els.voice.value.trim() || undefined,
          speed: Number(els.speed.value) || 1,
          format: 'plain',
        }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      const seconds = Number(response.headers.get('x-audio-seconds') || 0)
      els.testOut.textContent = `Audio généré : ${seconds.toFixed(2)} s`
      const audio = new Audio(URL.createObjectURL(blob))
      await audio.play().catch(function () {})
    } catch (error) {
      els.testOut.textContent = `Synthèse indisponible : ${error.message || error}`
    }
  }

  async function testDictation() {
    if (state.recording) return
    state.recording = true
    els.testOut.textContent = 'Parlez… (3 secondes)'
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (error) {
      els.testOut.textContent = 'Micro refusé'
      state.recording = false
      return
    }
    const context = new (window.AudioContext || window.webkitAudioContext)()
    const source = context.createMediaStreamSource(stream)
    const processor = context.createScriptProcessor(2048, 1, 1)
    const chunks = []
    processor.onaudioprocess = function (event) {
      const input = event.inputBuffer.getChannelData(0)
      const copy = new Float32Array(input.length)
      copy.set(input)
      chunks.push(copy)
    }
    source.connect(processor)
    processor.connect(context.destination)

    await new Promise(function (resolve) {
      setTimeout(resolve, 3000)
    })

    processor.disconnect()
    source.disconnect()
    stream.getTracks().forEach(function (track) {
      track.stop()
    })
    const rate = context.sampleRate
    await context.close()
    state.recording = false

    const merged = downsample(merge(chunks), rate)
    const blob = encodeWav(merged, 16000)
    els.testOut.textContent = 'Transcription…'
    try {
      const form = new FormData()
      form.append('audio', blob, 'test.wav')
      const response = await fetch(`${serviceUrl()}/stt?language=${encodeURIComponent((state.settings && state.settings.language) || 'fr')}`, {
        method: 'POST',
        body: form,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      els.testOut.textContent = payload.text
        ? `« ${payload.text} » · ${payload.latency_ms} ms`
        : 'Aucune parole détectée'
    } catch (error) {
      els.testOut.textContent = `Dictée indisponible : ${error.message || error}`
    }
  }

  function merge(chunks) {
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

  function downsample(buffer, sourceRate) {
    if (sourceRate === 16000) return buffer
    const ratio = sourceRate / 16000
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
    const write = function (offset, text) {
      for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index))
    }
    write(0, 'RIFF')
    view.setUint32(4, 36 + samples.length * 2, true)
    write(8, 'WAVE')
    write(12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    write(36, 'data')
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

  els.stt.addEventListener('click', function () {
    void toggle('stt')
  })
  els.tts.addEventListener('click', function () {
    void toggle('tts')
  })
  els.conv.addEventListener('click', function () {
    void toggle('conversation')
  })
  els.svcStart.addEventListener('click', function () {
    void serviceAction('start')
  })
  els.svcStop.addEventListener('click', function () {
    void serviceAction('stop')
  })
  els.svcRestart.addEventListener('click', function () {
    void serviceAction('restart')
  })
  els.svcRefresh.addEventListener('click', function () {
    void refresh()
  })
  els.save.addEventListener('click', function () {
    void saveSettings()
  })
  els.mic.addEventListener('change', function () {
    void saveSettings()
  })
  els.spokenRefresh.addEventListener('click', function () {
    void loadSpoken()
  })
  els.spokenReplay.addEventListener('click', function () {
    void replaySpoken()
  })
  els.testTts.addEventListener('click', function () {
    void testVoice()
  })
  els.testStt.addEventListener('click', function () {
    void testDictation()
  })

  void refresh()
  void loadSpoken()
  setInterval(function () {
    void loadSpoken()
  }, 8000)
  setInterval(function () {
    void refresh()
  }, 5000)
})()
