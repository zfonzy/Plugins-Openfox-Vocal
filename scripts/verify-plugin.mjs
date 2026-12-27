import assert from 'node:assert/strict'

const registrations = {
  settings: [],
  rpc: new Map(),
  uiComponents: [],
  settingsTabs: [],
  uiActions: [],
  hooks: new Map(),
  transforms: [],
  notifications: [],
  assets: [],
  panels: [],
}

const storageData = new Map()

const registry = {
  context: {
    id: 'openfox-voice',
    version: '1.0.0',
    runtime: { mode: 'production', configDirectory: '/tmp' },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    storage: {
      get: (key) => storageData.get(key),
      set: (key, value) => storageData.set(key, value),
    },
    settings: () => {
      if (registrations.settings.length === 0) return {}
      return {
        serviceUrl: 'http://127.0.0.1:8791',
        language: 'fr',
        voice: 'estelle',
        speed: 1.2,
        readCode: false,
        readReplies: true,
      }
    },
    notify: (request) => registrations.notifications.push(request),
    publish() {},
  },
  registerSettings: (schema) => registrations.settings.push(schema),
  registerRpc: (method, handler) => registrations.rpc.set(method, handler),
  registerUiComponent: (component) => registrations.uiComponents.push(component),
  registerSettingsTab: (tab) => registrations.settingsTabs.push(tab),
  registerUiAction: (action) => registrations.uiActions.push(action),
  registerAsset: (path) => registrations.assets.push(path),
  registerHook: (event, handler) => registrations.hooks.set(event, handler),
  registerMessageTransform: (transform) => registrations.transforms.push(transform),
  registerTool() {},
  registerCommand() {},
  registerSkillSource() {},
  registerUiBadge() {},
  registerUiPanel() {},
  registerUiOverride() {},
  registerUiPanel: (panel) => registrations.panels.push(panel),
  registerTransitionHandler() {},
  registerDangerLevel() {},
  registerVcsProvider() {},
  registerPreset() {},
  registerAuth() {},
  registerTransport() {},
  registerModelMetadataProvider() {},
}

const module = await import('../dist/index.js')
assert.equal(typeof module.register, 'function', 'plugin must export a named register function')
assert.equal(typeof module.deactivate, 'function', 'plugin must export a named deactivate function')
const definition = module.default
assert.equal(typeof definition.register, 'function', 'default export keeps the plugin definition')

await definition.register(registry)

const contextDescriptor = Object.getOwnPropertyDescriptor(registry, 'context')
Object.defineProperty(registry, 'context', {
  configurable: true,
  get() { throw new Error('Plugin context is only available while a plugin is registering') },
})

assert.equal(registrations.settings.length, 1, 'one settings schema')
assert.ok(registrations.settings[0].fields.length >= 10, 'settings schema exposes the voice options')

for (const method of [
  'voice.settings',
  'voice.status',
  'voice.preview',
  'voice.frame',
  'voice.state',
  'voice.setToggle',
  'voice.service',
  'voice.recordSpoken',
  'voice.lastSpoken',
  'voice.submit',
  'voice.replies',
  'voice.prepareSpeech',
  'voice.stop',
  'voice.resumeReplies',
  'voice.stageReply',
  'voice.settingsChanged',
]) {
  assert.ok(registrations.rpc.has(method), `rpc ${method} registered`)
}

assert.equal(registrations.uiComponents.length, 1, 'voice bar component registered')
assert.equal(registrations.assets.length, 8, 'static assets registered')
assert.ok(registrations.assets.includes('assets/voice.html'), 'voice.html asset registered')
assert.ok(registrations.assets.includes('assets/control.html'), 'control.html asset registered')
assert.ok(registrations.assets.includes('assets/runtime.js'), 'browser runtime asset registered')
assert.ok(registrations.assets.includes('assets/voice-worklet.js'), 'audio worklet asset registered')
const component = registrations.uiComponents[0]
assert.equal(component.zone, 'composer.toolbar')
assert.equal(component.contentSource.method, 'voice.frame')

assert.equal(registrations.panels.length, 1, 'control panel registered')
assert.equal(registrations.panels[0].id, 'voice-control')
assert.equal(registrations.panels[0].kind, 'iframe')
assert.equal(registrations.panels[0].url, 'control.html', 'panel uses host-relative asset name')

assert.equal(registrations.settingsTabs.length, 1, 'settings tab registered')
assert.equal(registrations.settingsTabs[0].id, 'voice')

assert.ok(registrations.hooks.has('message.created'), 'message hook registered')
assert.ok(registrations.hooks.has('turn.completed'), 'turn completion hook registered')
assert.ok(registrations.hooks.has('workflow.step.completed'), 'workflow completion hook registered')

const hookedSession = 'real-openfox-events'
const messageHook = registrations.hooks.get('message.created')
await messageHook({
  event: 'message.created',
  sessionId: hookedSession,
  timestamp: new Date().toISOString(),
  data: {
    messageId: 'work-comment',
    segments: [
      { type: 'thinking', content: 'Raisonnement interne à ne pas lire.' },
      { type: 'text', content: 'Commentaire technique à ne pas lire.' },
      { type: 'tool_call', toolCallId: 'tool-1' },
    ],
  },
})
await messageHook({
  event: 'message.created',
  sessionId: hookedSession,
  timestamp: new Date().toISOString(),
  data: {
    messageId: 'final-step-done',
    segments: [
      { type: 'thinking', content: 'Autre raisonnement interne.' },
      { type: 'text', content: 'Réponse finale à lire.' },
      { type: 'tool_call', toolCallId: 'step-done', name: 'step_done' },
    ],
  },
})
await registrations.hooks.get('workflow.step.completed')({
  event: 'workflow.step.completed',
  sessionId: hookedSession,
  timestamp: new Date().toISOString(),
  data: { messageId: 'final-step-done', reason: 'step_done' },
})
await messageHook({
  event: 'message.created',
  sessionId: hookedSession,
  timestamp: new Date().toISOString(),
  data: {
    messageId: 'final-without-tools',
    segments: [{ type: 'text', content: 'Réponse texte sans outil.' }],
  },
})
await messageHook({
  event: 'message.created',
  sessionId: hookedSession,
  timestamp: new Date().toISOString(),
  data: {
    messageId: 'explicit-user',
    role: 'user',
    segments: [{ type: 'text', content: 'Message utilisateur à ne pas lire.' }],
  },
})
const hookedReplies = registrations.rpc.get('voice.replies')({ sessionId: hookedSession, since: 0 }, {})
assert.deepEqual(
  hookedReplies.items.map((item) => ({ messageId: item.messageId, text: item.text })),
  [
    { messageId: 'final-step-done', text: 'Réponse finale à lire.' },
    { messageId: 'final-without-tools', text: 'Réponse texte sans outil.' },
  ],
  'real OpenFox events publish only final assistant text, including step_done',
)

assert.equal(registrations.transforms.length, 0, 'no prompt transform registered')

const frame = registrations.rpc.get('voice.frame')({ contributionId: 'voice-bar' }, { sessionId: 'session-42', workdir: '/tmp' })
assert.equal(frame.content.type, 'iframe')
assert.ok(frame.content.url.includes('session=session-42'), 'frame url carries the session id')
assert.ok(frame.content.url.startsWith('/api/plugins/openfox-voice/assets/assets/voice.html?'), 'frame uses the real asset route')

const changedSettings = await registrations.rpc.get('voice.settingsChanged')({
  settings: { serviceUrl: 'http://127.0.0.1:8791', assetBase: '/api/plugins/openfox-voice/assets', voice: 'estelle' },
}, {})
assert.equal(changedSettings.settings.voice, 'estelle', 'settings cache updates without registry.context')

const settings = registrations.rpc.get('voice.settings')({}, {})
assert.equal(settings.serviceUrl, 'http://127.0.0.1:8791')
assert.equal(settings.voice, 'estelle', ' persisted voice is read after schema registration')
assert.equal(settings.speed, 1.2, 'persisted speed is read after schema registration')

const initialState = await registrations.rpc.get('voice.state')({}, {})
assert.equal(initialState.sttEnabled, true, 'dictation enabled by default')
assert.equal(initialState.ttsEnabled, true, 'speech enabled by default')
assert.equal(initialState.settings.serviceUrl, 'http://127.0.0.1:8791')

const afterToggle = await registrations.rpc.get('voice.setToggle')({ target: 'tts', value: false }, {})
assert.equal(afterToggle.ttsEnabled, false, 'tts toggle persisted')
assert.equal(storageData.get('toggles.ttsEnabled'), false, 'tts toggle stored')

const frameDisabled = registrations.rpc.get('voice.frame')({ sessionId: 'session-42' }, {})
assert.ok(frameDisabled.content.url.includes('tts=0'), 'frame reflects disabled speech')
assert.ok(frameDisabled.content.url.includes('stt=1'), 'frame keeps dictation enabled')
const stopped = await registrations.rpc.get('voice.stop')({ sessionId: 'session-42' }, {})
assert.equal(stopped.taskCancelled, false, 'voice stop never cancels the OpenFox task')

const localService = await registrations.rpc.get('voice.service')({ action: 'status' }, {})
assert.equal(typeof localService.ok, 'boolean', 'service action returns a status')

const record = await registrations.rpc.get('voice.recordSpoken')({ text: 'Bonjour à l’oral.' }, {})
assert.equal(record.ok, true)
const last = await registrations.rpc.get('voice.lastSpoken')({}, {})
assert.equal(last.text, 'Bonjour à l’oral.', 'spoken text is kept for preview')

const originalFetch = globalThis.fetch
const renderRequests = []
globalThis.fetch = async (url, options = {}) => {
  const target = String(url)
  if (target.includes('/render')) {
    renderRequests.push({ url: target, body: options.body })
    return { ok: true, json: async () => ({ spoken: 'Réponse intégrale.' }) }
  }
  if (target.includes('/api/sessions/')) {
    throw new Error('server-side session API calls are forbidden; browser must authenticate')
  }
  return originalFetch(url, options)
}

try {
  const submit = registrations.rpc.get('voice.submit')
  const first = await submit({ text: 'Bonjour', utteranceId: 'u1', sessionId: 'session-42' }, {})
  const second = await submit({ text: 'Bonjour', utteranceId: 'u1', sessionId: 'session-42' }, {})
  assert.equal(first, second, 'duplicate submission shares one promise')
  assert.equal(first.delivery, 'browser', 'submission is delivered by authenticated browser')

  const replySession = 'reply-session'
  const userStage = await registrations.rpc.get('voice.stageReply')({
    sessionId: replySession, messageId: 'user-1', role: 'user', text: 'Ne pas lire.',
  }, {})
  assert.equal(userStage.ok, false, 'user messages are not read')

  const stageResults = []
  for (const messageId of ['assistant-1', 'assistant-2', 'assistant-1']) {
    const staged = await registrations.rpc.get('voice.stageReply')({
      sessionId: replySession, messageId, role: 'assistant', text: `Réponse ${messageId}.`,
    }, {})
    stageResults.push(staged.ok)
  }
  assert.deepEqual(stageResults, [true, true, false], 'assistant reply is staged once')
  const drained = registrations.rpc.get('voice.replies')({ sessionId: replySession, since: 0 }, {})
  assert.deepEqual(drained.items.map((item) => item.messageId), ['assistant-1', 'assistant-2'], 'burst replies are queued once')

  const markdown = '# Titre\n\n```ts\nconst secret = 1\n```'
  const prepared = await registrations.rpc.get('voice.prepareSpeech')({ text: markdown, readCode: true }, {})
  assert.equal(prepared.text, 'Réponse intégrale.', 'speech uses full render')
  const rendered = JSON.parse(renderRequests[0].body)
  assert.equal(rendered.text, '# Titre', 'oral summary excludes Markdown code')
  assert.equal(rendered.options.read_code, true, 'readCode reaches renderer')
} finally {
  globalThis.fetch = originalFetch
}

if (contextDescriptor) Object.defineProperty(registry, 'context', contextDescriptor)

console.log('plugin verification OK')
