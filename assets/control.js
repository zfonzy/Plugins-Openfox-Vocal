;(function () {
  'use strict'

  const PLUGIN_ID = 'openfox-voice'
  const params = new URLSearchParams(window.location.search)
  const TOKEN = params.get('token') || readStoredToken()

  function readStoredToken() {
    try {
      return window.localStorage.getItem('openfox_token') || ''
    } catch (_) {
      return ''
    }
  }

  const els = {
    badge: document.getElementById('badge'),
    stt: document.getElementById('toggle-stt'),
    tts: document.getElementById('toggle-tts'),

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
    sens: document.getElementById('set-sens'),
    voice: document.getElementById('set-voice'),
    speed: document.getElementById('set-speed'),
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
        els.sens.value = String(result.settings.sensitivity || 1)
        void loadMicrophones(result.settings.inputDevice || '')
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
      sensitivity: Number(els.sens.value) || 1,
      voice: els.voice.value.trim() || 'piper-siwis',
      speed: Number(els.speed.value) || 1,
    }
    els.saveState.textContent = 'Enregistrement…'
    try {
      const response = await api(`/api/plugins/${PLUGIN_ID}/settings?scope=global`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ values, scope: 'global' }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      await rpc('voice.settingsChanged', { settings: Object.assign({}, state.settings, values) })
      els.saveState.textContent = 'Enregistré'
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
      const recorder = new MediaRecorder(stream)
      const chunks = []
      recorder.ondataavailable = function (event) {
        if (event.data.size > 0) chunks.push(event.data)
      }
      const stopped = new Promise(function (resolve) {
        recorder.onstop = resolve
      })
      recorder.start()
      await new Promise(function (resolve) { setTimeout(resolve, 3000) })
      recorder.stop()
      await stopped
      stream.getTracks().forEach(function (track) { track.stop() })
      state.recording = false

      els.testOut.textContent = 'Transcription…'
      const form = new FormData()
      form.append('audio', new Blob(chunks, { type: recorder.mimeType }), 'test.webm')
      const language = (state.settings && state.settings.language) || 'fr'
      const response = await fetch(`${serviceUrl()}/stt?language=${encodeURIComponent(language === 'auto' ? '' : language)}`, {
        method: 'POST',
        body: form,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      els.testOut.textContent = payload.text
        ? `« ${payload.text} » · ${payload.latency_ms} ms`
        : 'Aucune parole détectée'
    } catch (error) {
      if (stream) stream.getTracks().forEach(function (track) { track.stop() })
      state.recording = false
      els.testOut.textContent = `Dictée indisponible : ${error.message || error}`
    }
  }

  els.stt.addEventListener('click', function () {
    void toggle('stt')
  })
  els.tts.addEventListener('click', function () {
    void toggle('tts')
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
  }, 15000)
  setInterval(function () {
    void refresh()
  }, 10000)
})()
