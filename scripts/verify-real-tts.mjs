import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { firefox } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const assets = path.join(root, 'assets')
const serviceUrl = process.env.OPENFOX_VOICE_SERVICE_URL || 'http://127.0.0.1:8791'
const sessionId = 'real-tts-verification'
const messageId = 'real-assistant-message'
const spokenText = 'La synthèse vocale locale est maintenant vérifiée.'
const healthResponse = await fetch(`${serviceUrl}/health`)
assert.equal(healthResponse.ok, true, 'real voice service must be reachable')
const health = await healthResponse.json()
assert.equal(health.ready, true, 'real STT and TTS engines must be ready')

const registrations = { rpc: new Map(), hooks: new Map() }
const storageData = new Map([
  ['toggles.sttEnabled', false],
  ['toggles.ttsEnabled', true],
  ['toggles.pluginEnabled', true],
])
const registry = {
  context: {
    id: 'openfox-voice',
    version: '2.0.0',
    runtime: { mode: 'production', configDirectory: os.tmpdir() },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    storage: {
      get: (key) => storageData.get(key),
      set: (key, value) => storageData.set(key, value),
    },
    settings: () => ({
      serviceUrl,
      assetBase: '/api/plugins/openfox-voice/assets',
      language: 'fr',
      voice: 'piper-siwis',
      speed: 1,
      readReplies: true,
      readCode: false,
    }),
    notify() {},
    publish() {},
  },
  registerSettings() {},
  registerRpc: (method, handler) => registrations.rpc.set(method, handler),
  registerUiComponent() {},
  registerSettingsTab() {},
  registerUiAction() {},
  registerAsset() {},
  registerHook: (event, handler) => registrations.hooks.set(event, handler),
  registerMessageTransform() {},
  registerTool() {},
  registerCommand() {},
  registerSkillSource() {},
  registerUiBadge() {},
  registerUiPanel() {},
  registerUiOverride() {},
  registerTransitionHandler() {},
  registerDangerLevel() {},
  registerVcsProvider() {},
  registerPreset() {},
  registerAuth() {},
  registerTransport() {},
  registerModelMetadataProvider() {},
}

const plugin = await import('../dist/index.js')
await plugin.register(registry)
const messageHook = registrations.hooks.get('message.created')
assert.equal(typeof messageHook, 'function')

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (url.pathname.startsWith('/api/plugins/openfox-voice/rpc/')) {
    const method = decodeURIComponent(url.pathname.split('/rpc/')[1])
    const handler = registrations.rpc.get(method)
    if (!handler) {
      response.writeHead(404).end()
      return
    }
    try {
      let body = ''
      for await (const chunk of request) body += chunk
      const params = JSON.parse(body || '{}').params || {}
      const result = await handler(params, { sessionId })
      response.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
      response.end(JSON.stringify({ result }))
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: String(error) }))
    }
    return
  }
  const pathname = url.pathname === '/' ? '/voice.html' : url.pathname
  const file = path.join(assets, pathname)
  if (!file.startsWith(`${assets}${path.sep}`) || !fs.existsSync(file)) {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, {
    'content-type': mime[path.extname(file)] || 'application/octet-stream',
    'access-control-allow-origin': '*',
  })
  fs.createReadStream(file).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'openfox-real-tts-'))
const capturedFiles = []
let browser

try {
  browser = await firefox.launch({
    executablePath: process.env.PLAYWRIGHT_FIREFOX_EXECUTABLE || firefox.executablePath(),
    headless: true,
    firefoxUserPrefs: {
      'media.navigator.streams.fake': true,
      'media.navigator.permission.disabled': true,
      'media.autoplay.default': 0,
      'media.autoplay.blocking_policy': 0,
      'media.autoplay.block-webaudio': false,
    },
  })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.route(`${serviceUrl}/tts`, async (route) => {
    const realResponse = await route.fetch()
    const body = await realResponse.body()
    const file = path.join(temporaryDirectory, `tts-${capturedFiles.length + 1}.wav`)
    fs.writeFileSync(file, body)
    capturedFiles.push(file)
    await route.fulfill({ response: realResponse, body })
  })
  await page.goto(`${origin}/voice.html?session=${sessionId}&service=${encodeURIComponent(serviceUrl)}&stt=0&tts=1&plugin=1`)
  await page.locator('#status').click()
  await page.waitForTimeout(500)
  await messageHook({
    event: 'message.created',
    sessionId,
    timestamp: new Date().toISOString(),
    data: {
      messageId,
      segments: [
        { type: 'thinking', content: 'Ce raisonnement ne doit pas être prononcé.' },
        { type: 'text', content: spokenText },
      ],
    },
  })
  await page.waitForFunction(() => {
    const current = window.__openfoxVoice?.()
    return current?.lastSpokenMessageId === 'real-assistant-message' &&
      current.events.some((event) => event.includes('playback:play-ended')) &&
      !current.speaking && current.queue === 0
  }, undefined, { timeout: 30000 })
  await page.waitForTimeout(1800)
  const current = await page.evaluate(() => window.__openfoxVoice())
  assert.deepEqual(errors, [])
  assert.equal(current.events.filter((event) => event.includes('playback:play-start')).length, 1)
  assert.equal(current.events.filter((event) => event.includes('playback:play-ended')).length, 1)
  assert.equal(capturedFiles.length, 1, 'exactly one real Piper request reaches the browser')
  assert.ok(fs.statSync(capturedFiles[0]).size > 1000)

  const form = new FormData()
  form.append('audio', new Blob([fs.readFileSync(capturedFiles[0])], { type: 'audio/wav' }), 'browser-tts.wav')
  const transcriptResponse = await fetch(`${serviceUrl}/stt?language=fr`, { method: 'POST', body: form })
  assert.equal(transcriptResponse.ok, true)
  const transcript = await transcriptResponse.json()
  const normalize = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
  assert.equal(normalize(transcript.text), normalize(spokenText), 'the exact browser WAV must transcribe as the intended French speech')
  assert.equal(normalize(transcript.text).includes('raisonnement'), false)
  console.log(`real TTS verification OK: ${transcript.text}`)
} finally {
  if (browser) await browser.close()
  await new Promise((resolve) => server.close(resolve))
  plugin.deactivate()
  fs.rmSync(temporaryDirectory, { recursive: true, force: true })
}
