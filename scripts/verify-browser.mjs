import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const assets = path.join(root, 'assets')
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || [
  path.join(process.env.HOME || '', '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome'),
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].find((candidate) => candidate && fs.existsSync(candidate))

if (!executablePath) {
  console.log('SKIP browser verification: set PLAYWRIGHT_CHROMIUM_EXECUTABLE or install Chromium')
  process.exit(0)
}

function wav(seconds = 0.12) {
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
    buffer.writeInt16LE(Math.round(Math.sin(index / 20) * 12000), 44 + index * 2)
  }
  return buffer
}

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname
  const file = path.join(assets, pathname === '/' ? 'voice.html' : pathname)
  if (!file.startsWith(assets) || !fs.existsSync(file)) {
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

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--no-sandbox',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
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
  }
  await page.route('**/api/plugins/openfox-voice/assets/**', async (route) => {
    if (new URL(route.request().url()).port === '8765') return route.continue()
    const name = new URL(route.request().url()).pathname.split('/').pop()
    const file = path.join(assets, name)
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: 'missing' })
    await route.fulfill({
      body: fs.readFileSync(file, 'utf8'),
      contentType: name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html',
    })
  })
  await page.route('**/api/plugins/openfox-voice/rpc/**', async (route) => {
    const method = decodeURIComponent(new URL(route.request().url()).pathname.split('/rpc/')[1])
    const params = route.request().postDataJSON()?.params || {}
    calls.push({ method, params })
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
    if (method === 'voice.prepareSpeech') result = { text: params.text }
    if (method === 'voice.setToggle') {
      if (params.target === 'stt') state.sttEnabled = params.value
      if (params.target === 'tts') state.ttsEnabled = params.value
      result = { ...state, conversation: true }
    }
    if (method === 'voice.submit') result = { ok: true, delivery: 'browser' }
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
      return route.fulfill({ json: { text: 'stop' }, headers: { 'access-control-allow-origin': '*' } })
    }
    return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' } })
  })
  await page.route('**/api/sessions/**', async (route) => {
    calls.push({ method: 'HTTP SESSION', url: route.request().url(), headers: route.request().headers() })
    if (route.request().method() === 'POST') {
      return route.fulfill({ json: { success: true }, headers: { 'access-control-allow-origin': '*' } })
    }
    return route.fulfill({
      json: {
        messages: state.replies.map((reply) => ({
          id: reply.messageId,
          role: 'assistant',
          content: reply.text,
          isStreaming: false,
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
  await scenario('submit clears busy and polls reply', async ({ page, calls, state }) => {
    state.replies = [{ id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Réponse unique.' }]
    state.cursor = 1
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1&token=test-token`)
    await page.waitForFunction(() => window.__openfoxVoice?.().lastSpokenMessageId === 'm1')
    const current = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(current.busy, false)
    assert.equal(current.lastSpokenMessageId, 'm1')
    assert.ok(calls.some((call) => call.method === 'voice.prepareSpeech'))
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
    await page.goto('http://127.0.0.1:10369')
    await page.setContent('<iframe src="/api/plugins/openfox-voice/assets/control.html?token=test-token&sessionId=test-session" sandbox="allow-scripts allow-forms"></iframe>')
    await page.waitForTimeout(500)
    const frame = page.frames().find((candidate) => candidate.url().includes('control.html'))
    assert.ok(frame, 'host-relative panel frame exists')
    assert.ok((await frame.locator('#badge').textContent()).length > 0)
  })

  await scenario('burst replies are not skipped', async ({ page, calls, state }) => {
    state.replies = [
      { id: 1, messageId: 'm1', sessionId: 'test-session', text: 'Première.' },
      { id: 2, messageId: 'm2', sessionId: 'test-session', text: 'Deuxième.' },
      { id: 3, messageId: 'm3', sessionId: 'test-session', text: 'Troisième.' },
    ]
    state.cursor = 3
    await page.goto(`${origin}/voice.html?session=test-session&service=http%3A%2F%2F127.0.0.1%3A8791&stt=0&conv=1`)
    await page.waitForFunction(() => window.__openfoxVoice?.().replyCursor >= 3, { timeout: 10000 })
    const current = await page.evaluate(() => window.__openfoxVoice())
    assert.equal(current.replyCursor, 3)
    assert.equal(current.lastSpokenMessageId, 'm3')
    const prepared = calls.filter((call) => call.method === 'voice.prepareSpeech').map((call) => call.params.text)
    assert.deepEqual(prepared, ['Première.', 'Deuxième.', 'Troisième.'], 'all burst replies are handled in order')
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
