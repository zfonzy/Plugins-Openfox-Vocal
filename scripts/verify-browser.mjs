import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { firefox } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const assets = path.join(root, 'assets')
const executablePath = process.env.PLAYWRIGHT_FIREFOX_EXECUTABLE || firefox.executablePath()

if (!fs.existsSync(executablePath)) {
  console.log('SKIP browser verification: run npx playwright install firefox')
  process.exit(0)
}

function wav(seconds = 0.4, amplitude = 12000) {
  const rate = 24000
  const count = Math.floor(rate * seconds)
  const buffer = Buffer.alloc(44 + count * 2)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + count * 2, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(count * 2, 40)
  for (let index = 0; index < count; index += 1) {
    buffer.writeInt16LE(Math.round(Math.sin(index / 20) * amplitude), 44 + index * 2)
  }
  return buffer
}

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname
  const file = path.join(assets, pathname === '/' ? 'voice.html' : pathname)
  if (!file.startsWith(`${assets}${path.sep}`) || !fs.existsSync(file)) {
    response.writeHead(404)
    response.end()
    return
  }
  response.writeHead(200, {
    'content-type': mime[path.extname(file)] || 'application/octet-stream',
    'access-control-allow-origin': '*',
  })
  fs.createReadStream(file).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const origin = `http://127.0.0.1:${port}`

const browser = await firefox.launch({
  executablePath,
  headless: true,
  firefoxUserPrefs: {
    'media.navigator.streams.fake': true,
    'media.navigator.permission.disabled': true,
    'media.autoplay.default': 0,
    'media.autoplay.blocking_policy': 0,
    'media.autoplay.block-webaudio': false,
  },
})

async function scenario(name, run) {
  const page = await browser.newPage()
  const errors = []
  const calls = []
  page.on('pageerror', (error) => errors.push(String(error)))
  const state = {
    sttEnabled: false,
    ttsEnabled: true,
    pluginEnabled: true,
    replies: [],
    cursor: 0,
    messages: null,
    isRunning: false,
    sttText: 'stop',
  }
  await page.route('**/api/plugins/openfox-voice/assets/**', async (route) => {
    if (new URL(route.request().url()).port === '8765') return route.continue()
    const name = new URL(route.request().url()).pathname.split('/').pop()
    const file = path.join(assets, name)
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: 'missing' })
    await route.fulfill({
      body: fs.readFileSync(file, 'utf8'),
      contentType: name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.wasm') ? 'application/wasm' : 'text/html',
    })
  })
  await page.route('**/api/plugins/openfox-voice/rpc/**', async (route) => {
    const method = decodeURIComponent(new URL(route.request().url()).pathname.split('/rpc/')[1])
    const params = route.request().postDataJSON()?.params || {}
    calls.push({ method, params, result: undefined })
    let result = { ok: true }
    if (method === 'voice.state') {
      result = {
        ...state,
        conversation: true,
        settings: {
          voice: 'piper-siwis',
          speed: 1,
          readReplies: true,
          readCode: false,
          language: 'fr',
          inputDevice: '',
          sensitivity: 1,
          silenceMs: 700,
          maxSeconds: 30,
        },
        health: { ok: true, ready: true, reachable: true },
      }
    }
    if (method === 'voice.replies') {
      result = {
        items: state.replies.filter((reply) => reply.id > Number(params.since || 0)),
        cursor: state.cursor,
      }
    }
    if (method === 'voice.prepareSpeech') {
      const lines = String(params.text || '').split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 4)
      result = { text: lines.join('\n') }
    }
    if (method === 'voice.setToggle') {
      if (params.target === 'stt') state.sttEnabled = params.value
      if (params.target === 'tts') state.ttsEnabled = params.value
      result = { ...state, conversation: true }
    }
    if (method === 'voice.submit') result = { ok: true, delivery: 'browser', text: params.text }
    if (method === 'voice.stageReply') {
      const staged = { id: ++state.cursor, messageId: params.messageId, sessionId: params.sessionId, text: params.text, role: params.role }
      state.replies.push(staged)
      result = { ok: true }
    }
    if (method === 'voice.plugin' && params.action === 'stop') {
      state.pluginEnabled = false
      state.sttEnabled = false
      state.ttsEnabled = false
      result = { ok: true, ...state }
    }
    calls[calls.length - 1].result = result
    await route.fulfill({ json: { result }, headers: { 'access-control-allow-origin': '*' } })
  })
  await page.route('http://127.0.0.1:8791/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/health') {
      return route.fulfill({ json: { ok: true, ready: true }, headers: { 'access-control-allow-origin': '*' } })
    }
    if (url.pathname === '/tts') {
      calls.push({ method: 'HTTP TTS', params: route.request().postDataJSON() })
      await new Promise((resolve) => setTimeout(resolve, 80))
      return route.fulfill({
        status: 200,
        body: wav(),
        headers: { 'content-type': 'audio/wav', 'access-control-allow-origin': '*' },
      })
    }
    if (url.pathname === '/stt') {
      calls.push({ method: 'HTTP STT', url: route.request().url() })
      return route.fulfill({ json: { text: state.sttText }, headers: { 'access-control-allow-origin': '*' } })
    }
    return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' } })
  })
  await page.route('**/api/sessions/**', async (route) => {
    calls.push({ method: 'HTTP SESSION', url: route.request().url(), httpMethod: route.request().method(), headers: route.request().headers() })
    if (route.request().method() === 'POST') {
      return route.fulfill({ json: { success: true }, headers: { 'access-control-allow-origin': '*' } })
    }
    return route.fulfill({
      json: {
        session: { isRunning: state.isRunning === true },
        messages: state.messages || state.replies.map((reply) => ({
          id: reply.messageId,
          role: reply.role || 'assistant',
          content: reply.text,
          isStreaming: false,
          timestamp: reply.timestamp || new Date(Date.now() + 1000).toISOString(),
        })),
      },
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  try {
    await run({ page, errors, calls, state })
    assert.deepEqual(errors, [], `${name}: no browser errors`)
    console.log(`OK ${name}`)
  } finally {
    await page.close()
  }
}

try {
  await scenario('completed message text plays audio exactly once', async ({ page, calls, state }) => {
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1&token=test-token`)
    await page.waitForTimeout(300)
    state.replies = [{ id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Réponse unique.' }]
    state.cursor = 1
    await page.waitForFunction(() => window.__openfoxVoice?.().events.some((event) => event.includes('playback:play-ended')), undefined, { timeout: 10000 })
    await page.waitForTimeout(1800)
    const current = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(current.busy, false)
    assert.equal(current.lastSpokenMessageId, 'm1')
    assert.equal(current.speaking, false)
    assert.equal(current.events.filter((event) => event.includes('playback:play-start')).length, 1)
    assert.equal(current.events.filter((event) => event.includes('playback:play-ended')).length, 1)
    assert.equal(calls.filter((call) => call.method === 'HTTP TTS').length, 1)
    assert.deepEqual(calls.filter((call) => call.method === 'voice.prepareSpeech').map((call) => call.params.text), ['Réponse unique.'])
    assert.equal(calls.filter((call) => call.method === 'HTTP SESSION' && call.url.endsWith('/message')).length, 0, 'segment text needs no duplicate session POST')
  })

  await scenario('completed session reply with tools is read once after a dictated question', async ({ page, calls, state }) => {
    state.messages = [
      { id: 'question-1', role: 'user', content: 'Question dictée.', timestamp: '2026-12-20T22:00:00.000Z' },
      { id: 'working-comment', role: 'assistant', content: 'Commentaire de travail.', isStreaming: false, timestamp: '2026-12-20T22:00:01.000Z' },
      { id: 'final-answer', role: 'assistant', content: 'Réponse finale avec outils.', isStreaming: false, isComplete: true, completeReason: 'complete', timestamp: '2026-12-20T22:00:02.000Z' },
    ]
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1&token=test-token`)
    await page.waitForFunction(() => window.__openfoxVoice?.().lastSpokenMessageId === 'final-answer' && !window.__openfoxVoice?.().speaking, undefined, { timeout: 10000 })
    await page.waitForTimeout(1800)
    const current = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(current.events.filter((event) => event.includes('playback:play-ended')).length, 1)
    assert.deepEqual(calls.filter((call) => call.method === 'voice.prepareSpeech').map((call) => call.params.text), ['Réponse finale avec outils.'])
  })

  await scenario('running session does not publish an unfinished reply', async ({ page, calls, state }) => {
    state.isRunning = true
    state.messages = [
      { id: 'unfinished', role: 'assistant', content: 'Réponse encore en cours.', isStreaming: true, timestamp: new Date().toISOString() },
    ]
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1&token=test-token`)
    await page.waitForTimeout(2200)
    assert.equal(calls.filter((call) => call.method === 'voice.stageReply').length, 0)
    assert.equal(calls.filter((call) => call.method === 'HTTP TTS').length, 0)
  })

  await scenario('oral summary stops after one short reading', async ({ page, calls, state }) => {
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1`)
    await page.waitForFunction(() => window.__openfoxVoice?.().replyInitialized)
    state.replies = [
      { id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Ligne un.\nLigne deux.\nLigne trois.\nLigne quatre.\nLigne cinq à ne pas lire.' },
      { id: 2, messageId: 'm2', sessionId: 'test-session', text: 'Commentaire technique à ne pas lire.' },
    ]
    state.cursor = 2
    await page.waitForFunction(() => window.__openfoxVoice?.().lastSpokenMessageId === 'm1' && !window.__openfoxVoice?.().speaking, undefined, { timeout: 10000 })
    await page.waitForTimeout(2200)
    const ttsCalls = calls.filter((call) => call.method === 'HTTP TTS')
    const prepareCalls = calls.filter((call) => call.method === 'voice.prepareSpeech')
    assert.equal(prepareCalls.length, 1, 'only one reply is prepared after the summary')
    assert.equal(prepareCalls[0].result.text.split('\n').length <= 4, true, 'summary has at most four lines')
    assert.equal(prepareCalls[0].result.text.includes('Ligne cinq'), false)
    assert.equal(prepareCalls[0].result.text.includes('Commentaire technique'), false)
    assert.equal(ttsCalls.every((call) => !call.params.text.includes('Ligne cinq') && !call.params.text.includes('Commentaire technique')), true)
    assert.equal((await page.evaluate(() => window.__openfoxVoice())).replyPending, 0)
  })

  await scenario('empty and explicit non-assistant messages are never spoken', async ({ page, calls, state }) => {
    state.replies = [
      { id: 1, messageId: 'empty-1', sessionId: 'test-session', text: '' },
      { id: 2, messageId: 'user-1', sessionId: 'test-session', text: 'Ne pas lire.', role: 'user' },
    ]
    state.cursor = 2
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1&token=test-token`)
    await page.waitForTimeout(2200)
    assert.equal(calls.filter((call) => call.method === 'HTTP TTS').length, 0)
    assert.equal(calls.filter((call) => call.method === 'voice.prepareSpeech').length, 0)
    assert.equal((await page.evaluate(() => window.__openfoxVoice())).replyCursor, 2, 'rejected candidates do not block the queue')
  })

  await scenario('microphone and synthesis waveforms stay visible and animate', async ({ page, state }) => {
    state.replies = [{ id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Réponse unique.' }]
    state.cursor = 1
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1`)
    await page.setViewportSize({ width: 1400, height: 84 })
    await page.waitForFunction(() => [...document.querySelectorAll('#wave-tts span')].some((bar) => bar.getBoundingClientRect().height > 8), undefined, { timeout: 10000 })
    const layout = await page.evaluate(() => {
      const available = document.getElementById('speaker').getBoundingClientRect().left -
        document.getElementById('mic').getBoundingClientRect().right
      const channels = [...document.querySelectorAll('.wave-channel')].map((channel) => {
        const element = channel.querySelector('.wave-half')
        const bars = [...element.children]
        const bounds = element.getBoundingClientRect()
        return {
          id: element.id,
          label: channel.querySelector('.wave-label')?.textContent,
          channelWidth: channel.getBoundingClientRect().width,
          width: bounds.width,
          height: bounds.height,
          barWidth: bars[0]?.getBoundingClientRect().width,
          barCount: bars.length,
          firstLeft: bars[0]?.getBoundingClientRect().left - bounds.left,
          lastRight: bounds.right - bars.at(-1)?.getBoundingClientRect().right,
          maxHeight: Math.max(...bars.map((bar) => bar.getBoundingClientRect().height)),
          color: getComputedStyle(bars[0]).backgroundColor,
        }
      })
      const rectangle = (selector) => {
        const bounds = document.querySelector(selector).getBoundingClientRect()
        return { top: bounds.top, bottom: bounds.bottom, center: bounds.top + bounds.height / 2 }
      }
      return {
        available,
        waveformWidth: document.getElementById('waveform').getBoundingClientRect().width,
        channels,
        vertical: {
          bar: rectangle('#bar'),
          readout: rectangle('.readout'),
          status: rectangle('#status'),
          waveform: rectangle('#waveform'),
          meta: rectangle('.meta'),
          mic: rectangle('#mic'),
          speaker: rectangle('#speaker'),
        },
      }
    })
    assert.deepEqual(layout.channels.map((wave) => wave.label), ['Micro', 'Voix'])
    assert.equal(layout.channels.length, 2)
    assert.ok(layout.vertical.status.top >= layout.vertical.bar.top, 'status is not clipped at the top')
    assert.ok(layout.vertical.meta.bottom <= layout.vertical.bar.bottom, 'metadata is not clipped at the bottom')
    assert.ok(layout.vertical.readout.top >= layout.vertical.bar.top && layout.vertical.readout.bottom <= layout.vertical.bar.bottom, 'readout fits inside the bar')
    for (const side of ['mic', 'speaker']) {
      assert.ok(Math.abs(layout.vertical[side].center - layout.vertical.bar.center) <= 1, `${side} stays vertically centered`)
      assert.ok(Math.abs(layout.vertical.waveform.center - layout.vertical[side].center) <= 1, `waveforms align with ${side}`)
    }
    assert.ok(Math.abs(layout.channels[0].channelWidth - layout.channels[1].channelWidth) <= 1, 'both channels have equal width')
    assert.ok(layout.waveformWidth >= layout.available * 0.75, 'waveforms use the space between Écoute and Voix')
    for (const wave of layout.channels) {
      assert.ok(wave.channelWidth >= layout.available * 0.35, `${wave.id}: channel occupies about half the central space`)
      assert.ok(wave.width >= wave.channelWidth - 40, `${wave.id}: traits fill their channel (${wave.width}/${wave.channelWidth})`)
      assert.ok(wave.height >= 20, `${wave.id}: visualizer is tall enough to see`)
      assert.ok(wave.barWidth >= 3, `${wave.id}: traits are thick enough to see`)
      assert.ok(wave.barCount > 12, `${wave.id}: traits fill the available width`)
      assert.ok(wave.firstLeft < 3 && wave.lastRight < 3, `${wave.id}: traits span both edges`)
    }
    assert.equal(layout.channels[0].color, 'rgb(22, 128, 60)', 'micro visualizer is green')
    assert.notEqual(layout.channels[0].color, layout.channels[1].color, 'micro and synthesis are visually distinct')
    assert.ok(layout.channels.find((wave) => wave.id === 'wave-tts').maxHeight > 8, 'synthesis audio produces a visible trait')
    state.sttEnabled = true
    await page.waitForFunction(() => window.__openfoxVoice?.().worklet, { timeout: 12000 })
    await page.waitForFunction(() => [...document.querySelectorAll('#wave-mic span')].some((bar) => bar.getBoundingClientRect().height > 8), undefined, { timeout: 12000 })
    assert.ok(await page.locator('#wave-mic').evaluate((element) => element.classList.contains('live')))
    assert.ok(await page.locator('#wave-mic').evaluate((element) => Math.max(...[...element.children].map((bar) => bar.getBoundingClientRect().height)) > 8))
    for (const width of [900, 1200, 1600]) {
      await page.setViewportSize({ width, height: 84 })
      await page.waitForTimeout(150)
      const dimensions = await page.evaluate(() => ({
        mic: document.getElementById('wave-mic').getBoundingClientRect().width,
        tts: document.getElementById('wave-tts').getBoundingClientRect().width,
        container: document.getElementById('waveform').getBoundingClientRect().width,
      }))
      console.log(`waveform dimensions at ${width}px: ${JSON.stringify(dimensions)}`)
      assert.ok(dimensions.mic > 100 && dimensions.tts > 100, `${width}px: both trait lines remain visible`)
      assert.ok(Math.abs(dimensions.mic - dimensions.tts) <= 1, `${width}px: both lines keep equal width`)
      assert.ok(dimensions.mic + dimensions.tts >= dimensions.container - 16, `${width}px: lines fill the central space`)
    }
  })

  await scenario('dictation fills the parent composer then sends once', async ({ page, calls, state }) => {
    await page.addInitScript(() => {
      const OriginalAudioWorkletNode = window.AudioWorkletNode
      window.AudioWorkletNode = class extends OriginalAudioWorkletNode {
        constructor(...args) {
          super(...args)
          window.__voiceCaptureOptions = args[2]
          Object.defineProperty(this.port, 'onmessage', {
            configurable: true,
            get() { return this.__voiceTestHandler || null },
            set(handler) {
              this.__voiceTestHandler = handler
              if (handler) window.__voiceTestEmit = (frame) => handler({ data: frame })
            },
          })
        }
      }
    })
    state.sttEnabled = true
    state.sttText = 'Bonjour OpenFox'
    await page.route(`${origin}/composer-host`, (route) => route.fulfill({
      contentType: 'text/html',
      body: `<textarea id="openfox-chat-textarea" data-testid="chat-input-textarea"></textarea><button data-testid="chat-send-button" disabled>Envoyer</button><iframe src="${origin}/voice.html?session=test-session&amp;service=http%3A%2F%2F127.0.0.1%3A8791&amp;stt=1&amp;conv=1" sandbox="allow-scripts allow-forms allow-same-origin"></iframe>`,
    }))
    const voiceFrame = page.waitForEvent('framenavigated', {
      predicate: (frame) => frame !== page.mainFrame() && frame.url().includes('/voice.html?session=test-session'),
    })
    await page.goto(`${origin}/composer-host`, { waitUntil: 'commit' })
    await page.evaluate(() => {
      const textarea = document.getElementById('openfox-chat-textarea')
      const send = document.querySelector('[data-testid="chat-send-button"]')
      send.addEventListener('click', () => {
        window.__composerSent = (window.__composerSent || 0) + 1
        window.__composerSentText = textarea.value
      })
      textarea.addEventListener('input', () => { send.disabled = !textarea.value.trim() })
    })
    const frame = await voiceFrame
    assert.ok(frame, 'voice bar runs in the parent composer iframe')
    await frame.waitForFunction(() => window.__voiceTestEmit && window.__openfoxVoice?.().worklet, undefined, { timeout: 12000 })
    assert.equal(await frame.evaluate(() => window.__voiceCaptureOptions.numberOfOutputs), 1, 'capture stays active through a muted technical output')
    assert.deepEqual(await frame.evaluate(() => window.__voiceCaptureOptions.outputChannelCount), [1])
    assert.equal(await frame.evaluate(() => window.__openfoxVoice().events.some((event) => event.includes('rnnoise-started'))), true, 'RNNoise loads in the real capture chain')
    await frame.evaluate(() => {
      const start = performance.now()
      for (let index = 0; index < 12; index += 1) {
        const samples = new Float32Array(960)
        samples.fill(0.12)
        window.__voiceTestEmit({ type: 'audio', samples, rms: 0.12, rawRms: 0.12, referenceActive: false, at: start + index * 20 })
      }
      for (let index = 0; index < 40; index += 1) {
        const samples = new Float32Array(960)
        samples.fill(0.001)
        window.__voiceTestEmit({ type: 'audio', samples, rms: 0.001, rawRms: 0.001, referenceActive: false, at: start + 240 + index * 20 })
      }
    })
    await page.waitForFunction(() => window.__composerSent === 1, undefined, { timeout: 8000 })
    const sent = await page.evaluate(() => ({ sent: window.__composerSent, text: window.__composerSentText }))
    const transcript = await frame.evaluate(() => ({
      hidden: document.getElementById('transcript').hidden,
      text: document.getElementById('transcript').textContent,
    }))
    const result = {
      sent: sent.sent,
      text: sent.text,
      transcriptHidden: transcript.hidden,
      transcriptText: transcript.text,
    }
    assert.equal(result.sent, 1)
    assert.equal(result.text, 'Bonjour OpenFox')
    assert.equal(result.transcriptHidden, true)
    assert.equal(result.transcriptText, '')
    assert.equal(calls.filter((call) => call.method === 'HTTP SESSION' && call.url.endsWith('/message')).length, 0, 'composer sends the message, not a duplicate API request')
  })

  await scenario('parasite transcriptions are ignored without composer delivery', async ({ page, calls }) => {
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1`)
    const decisions = await page.evaluate(() => ['Euh…', 'Mm-hmm.', 'Sous-titres.', 'Ну, стоп, стоп.']
      .map((text) => window.OpenFoxVoiceRuntime.classifyUtterance(text)))
    assert.ok(decisions.every((decision) => decision.action === 'ignore'))
    assert.equal(calls.filter((call) => call.method === 'voice.submit').length, 0)
  })

  await scenario('ignored transcription pauses before listening again', async ({ page, calls, state }) => {
    await page.addInitScript(() => {
      const OriginalAudioWorkletNode = window.AudioWorkletNode
      window.AudioWorkletNode = class extends OriginalAudioWorkletNode {
        constructor(...args) {
          super(...args)
          Object.defineProperty(this.port, 'onmessage', {
            configurable: true,
            get() { return this.__voiceTestHandler || null },
            set(handler) {
              this.__voiceTestHandler = handler
              if (handler) window.__voiceTestEmit = (frame) => handler({ data: frame })
            },
          })
        }
      }
    })
    state.sttEnabled = true
    state.sttText = 'Mm-hmm.'
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=1&conv=1`)
    await page.waitForFunction(() => window.__voiceTestEmit && window.__openfoxVoice?.().worklet, undefined, { timeout: 12000 })
    const emitUtterance = async () => {
      await page.evaluate(() => {
        const start = performance.now()
        for (let index = 0; index < 12; index += 1) {
          const samples = new Float32Array(960)
          samples.fill(0.12)
          window.__voiceTestEmit({ type: 'audio', samples, rms: 0.12, rawRms: 0.12, referenceActive: false, at: start + index * 20 })
        }
        for (let index = 0; index < 40; index += 1) {
          const samples = new Float32Array(960)
          samples.fill(0.001)
          window.__voiceTestEmit({ type: 'audio', samples, rms: 0.001, rawRms: 0.001, referenceActive: false, at: start + 240 + index * 20 })
        }
      })
    }
    await emitUtterance()
    await page.waitForFunction(() => window.__openfoxVoice?.().events.some((event) => event.includes('stt-ignored')), undefined, { timeout: 8000 })
    assert.equal(await page.evaluate(() => window.__openfoxVoice().micOpen), false)
    const sttCount = calls.filter((call) => call.method === 'HTTP STT').length
    await page.waitForTimeout(500)
    assert.equal(calls.filter((call) => call.method === 'HTTP STT').length, sttCount, 'no immediate STT retry burst')
    await page.waitForFunction(() => window.__openfoxVoice?.().micOpen, undefined, { timeout: 4000 })
  })

  await scenario('control panel works in opaque origin', async ({ page }) => {
    await page.goto(`${origin}/control.html?token=test-token`)
    await page.evaluate(() => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() { throw new DOMException('opaque origin', 'SecurityError') },
      })
    })
    await page.reload()
    await page.waitForFunction(() => document.querySelector('#badge')?.textContent?.length > 0)
    await page.locator('#svc-refresh').click()
    assert.ok((await page.locator('#badge').textContent()).length > 0)
  })

  await scenario('host-relative panel works in opaque sandbox', async ({ page }) => {
    await page.goto(`${origin}/voice.html`)
    await page.setContent('<iframe src="/api/plugins/openfox-voice/assets/control.html?token=test-token&sessionId=test-session" sandbox="allow-scripts allow-forms"></iframe>', { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1000)
    const frame = page.frames().find((candidate) => candidate.url().includes('control.html'))
    assert.ok(frame, 'host-relative panel frame exists')
    assert.ok((await frame.locator('#badge').textContent()).length > 0)
  })

  await scenario('only one reply is read per question', async ({ page, calls, state }) => {
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1`)
    await page.waitForFunction(() => window.__openfoxVoice?.().replyInitialized)
    state.replies = [
      { id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Première.' },
      { id: 2, messageId: 'm2', sessionId: 'test-session', text: 'Deuxième.' },
      { id: 3, messageId: 'm3', sessionId: 'test-session', text: 'Troisième.' },
    ]
    state.cursor = 3
    await page.waitForFunction(() => window.__openfoxVoice?.().lastSpokenMessageId === 'm1' && !window.__openfoxVoice?.().speaking && window.__openfoxVoice?.().queue === 0, undefined, { timeout: 15000 })
    await page.waitForTimeout(1800)
    const current = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(current.lastSpokenMessageId, 'm1')
    assert.equal(current.events.filter((event) => event.includes('playback:play-ended')).length, 1)
    const prepared = calls.filter((call) => call.method === 'voice.prepareSpeech').map((call) => call.params.text)
    assert.deepEqual(prepared, ['Première.'], 'later replies in the same question are not spoken')
  })

  await scenario('manual interruption silences gain and prevents every later phrase', async ({ page, calls, state }) => {
    await page.addInitScript(() => {
      const OriginalAudioWorkletNode = window.AudioWorkletNode
      window.AudioWorkletNode = class extends OriginalAudioWorkletNode {
        constructor(...args) {
          super(...args)
          window.__voiceCaptureOptions = args[2]
          Object.defineProperty(this.port, 'onmessage', {
            configurable: true,
            get() { return this.__voiceTestHandler || null },
            set(handler) {
              this.__voiceTestHandler = handler
              if (handler) window.__voiceTestEmit = (frame) => handler({ data: frame })
            },
          })
        }
      }
      const originalCreateGain = AudioContext.prototype.createGain
      AudioContext.prototype.createGain = function () {
        const gain = originalCreateGain.call(this)
        window.__voiceTestGains = window.__voiceTestGains || []
        window.__voiceTestGains.push(gain)
        return gain
      }
    })
    state.sttEnabled = true
    state.replies = [
      { id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Première phrase. Deuxième phrase.' },
      { id: 2, messageId: 'm2', sessionId: 'test-session', text: 'Réponse suivante.' },
    ]
    state.cursor = 2
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=1&conv=1`)
    await page.waitForFunction(() => window.__openfoxVoice?.().events.some((event) => event.includes('playback:play-start')) && window.__voiceTestEmit && window.__voiceTestGains?.length, undefined, { timeout: 10000 })
    const before = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(before.micOpen, true)
    assert.equal(before.recognitionStandby, true)
    await page.locator('#mic').click()
    await page.waitForFunction(() => {
      const current = window.__openfoxVoice?.()
      return current && !current.speaking && current.queue === 0 && !current.recognitionStandby
    }, undefined, { timeout: 3000 })
    const gains = await page.evaluate(() => window.__voiceTestGains.map((gain) => gain.gain.value))
    assert.ok(gains.every((value) => value === 0), 'every playback gain is zero immediately after interruption')
    await page.waitForTimeout(1200)
    const after = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(after.speaking, false)
    assert.equal(after.queue, 0)
    assert.equal(after.replyPending, 0)
    assert.equal(after.events.filter((event) => event.includes('playback:play-start')).length, 1, 'no later phrase starts after interruption')
    assert.equal(calls.filter((call) => call.method === 'voice.prepareSpeech').length, 1, 'no later reply is prepared after interruption')
  })

  await scenario('recognition enters standby during synthesis and manual interruption resumes capture', async ({ page, state }) => {
    await page.addInitScript(() => {
      window.__voiceTestFrame = null
      const OriginalAudioWorkletNode = window.AudioWorkletNode
      window.AudioWorkletNode = class extends OriginalAudioWorkletNode {
        constructor(...args) {
          super(...args)
          const originalPostMessage = this.port.postMessage.bind(this.port)
          this.port.postMessage = (message, transfer) => {
            if (message?.type === 'reference') window.__voiceTestReference = true
            return originalPostMessage(message, transfer)
          }
          Object.defineProperty(this.port, 'onmessage', {
            configurable: true,
            get() { return this.__voiceTestHandler || null },
            set(handler) {
              this.__voiceTestHandler = handler
              if (handler) {
                window.__voiceTestEmit = (frame) => handler({ data: frame })
              }
            },
          })
        }
      }
    })
    state.sttEnabled = true
    state.replies = [{ id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Réponse longue.' }]
    state.cursor = 1
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=1&conv=1`)
    await page.waitForFunction(() => window.__openfoxVoice?.().events.some((event) => event.includes('playback:play-start')) && window.__voiceTestEmit, undefined, { timeout: 10000 })
    const before = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(before.micOpen, true, 'microphone track remains enabled during synthesis standby')
    assert.equal(before.recognitionStandby, true, 'recognition must enter standby during synthesis')
    await page.evaluate(() => {
      const samples = new Float32Array(4800)
      samples.fill(0.12)
      window.__voiceTestEmit({
        type: 'audio', samples, rms: 0.12, rawRms: 0.12,
        correlation: 0.9, residualRatio: 0.2, referenceActive: true, at: performance.now(),
      })
    })
    await page.waitForTimeout(250)
    const standby = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(standby.speaking, true, 'synthesis must continue while recognition is in standby')
    assert.equal(standby.capturing, false)
    assert.equal(standby.events.some((event) => event.includes('user-onset')), false)
    await page.locator('#mic').click()
    await page.waitForFunction(() => {
      const current = window.__openfoxVoice?.()
      return current && !current.speaking && !current.recognitionStandby && current.micOpen
    }, undefined, { timeout: 3000 })
    const after = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(after.queue, 0)
    assert.equal(after.micOpen, true)
    assert.equal(after.recognitionStandby, false)
  })

  await scenario('arriving replies do not cut or extend the current summary', async ({ page, calls, state }) => {
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1`)
    await page.waitForFunction(() => window.__openfoxVoice?.().replyInitialized)
    state.replies = [{ id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Première réponse.' }]
    state.cursor = 1
    await page.waitForFunction(() => window.__openfoxVoice?.().speaking, undefined, { timeout: 10000 })
    state.replies.push({ id: 2, messageId: 'm2', sessionId: 'test-session', text: 'Deuxième réponse.' })
    state.cursor = 2
    await page.waitForFunction(() => window.__openfoxVoice?.().lastSpokenMessageId === 'm1' && !window.__openfoxVoice?.().speaking && window.__openfoxVoice?.().queue === 0, undefined, { timeout: 15000 })
    await page.waitForTimeout(1800)
    const current = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(current.events.filter((event) => event.includes('playback:play-ended')).length, 1)
    assert.equal(current.events.some((event) => event.includes('interrupt-call:replace')), false, 'new reply must not cancel active speech')
    assert.deepEqual(calls.filter((call) => call.method === 'voice.prepareSpeech').map((call) => call.params.text), ['Première réponse.'], 'later reply is not appended to the summary')
  })

  await scenario('power stop cancels pending reply playback', async ({ page, calls, state }) => {
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1`)
    await page.waitForTimeout(300)
    state.replies = [
      { id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Première.' },
      { id: 2, messageId: 'm2', sessionId: 'test-session', text: 'Deuxième.' },
      { id: 3, messageId: 'm3', sessionId: 'test-session', text: 'Troisième.' },
    ]
    state.cursor = 3
    await page.waitForFunction(() => window.__openfoxVoice?.().lastSpokenMessageId === 'm1' && window.__openfoxVoice?.().speaking, undefined, { timeout: 10000 })
    await page.locator('#power').click()
    await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Plugin arrêté')
    await page.waitForTimeout(1500)
    const prepared = calls.filter((call) => call.method === 'voice.prepareSpeech').map((call) => call.params.text)
    assert.deepEqual(prepared, ['Première.'], 'stop prevents every pending reply from reaching TTS')
    const current = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(current.speaking, false)
    assert.equal(current.queue, 0)
    assert.equal(current.replyPending, 0)
    assert.equal(current.replyDraining, false)
  })

  await scenario('session authentication errors are reported', async ({ page }) => {
    await page.route('**/api/sessions/**/message', (route) => route.fulfill({ status: 401, json: { error: 'Unauthorized' } }))
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1`)
    await page.waitForTimeout(200)
    const status = await page.locator('#status').textContent()
    assert.ok(status.length > 0)
  })

  await scenario('automatic language reaches STT unchanged', async ({ page, calls }) => {
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&language=auto&stt=0&conv=1`)
    await page.waitForTimeout(200)
    const sttCalls = calls.filter((call) => call.method === 'HTTP STT')
    assert.ok(sttCalls.every((call) => new URL(call.url).searchParams.get('language') === ''), 'auto stays empty, not fr')
  })

  await scenario('persisted toggles and detector settings synchronize', async ({ page, state }) => {
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1`)
    await page.waitForTimeout(300)
    state.ttsEnabled = false
    state.sttEnabled = true
    state.pluginEnabled = true
    await page.waitForFunction(() => window.__openfoxVoice?.().capture && window.__openfoxVoice?.().worklet, { timeout: 12000 })
    const current = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(current.speaking, false)
    assert.equal(current.capture, true)
    assert.equal(current.worklet, true)
  })
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
}

console.log('browser verification OK')
