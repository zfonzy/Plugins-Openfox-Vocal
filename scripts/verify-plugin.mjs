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
    settings: () => ({
      serviceUrl: 'http://127.0.0.1:8791',
      language: 'fr',
      voice: 'ff_siwis',
      speed: 1,
      readMode: 'summary',
      readReplies: true,
      progressNotes: true,
    }),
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

assert.equal(registrations.settings.length, 1, 'one settings schema')
assert.ok(registrations.settings[0].fields.length >= 10, 'settings schema exposes the voice options')

for (const method of [
  'voice.settings',
  'voice.status',
  'voice.progress',
  'voice.preview',
  'voice.frame',
  'voice.state',
  'voice.setToggle',
  'voice.service',
  'voice.recordSpoken',
  'voice.lastSpoken',
]) {
  assert.ok(registrations.rpc.has(method), `rpc ${method} registered`)
}

assert.equal(registrations.uiComponents.length, 1, 'voice bar component registered')
assert.equal(registrations.assets.length, 6, 'static assets registered')
assert.ok(registrations.assets.includes('assets/voice.html'), 'voice.html asset registered')
assert.ok(registrations.assets.includes('assets/control.html'), 'control.html asset registered')
const component = registrations.uiComponents[0]
assert.equal(component.zone, 'composer.toolbar')
assert.equal(component.contentSource.method, 'voice.frame')

assert.equal(registrations.panels.length, 1, 'control panel registered')
assert.equal(registrations.panels[0].id, 'voice-control')
assert.equal(registrations.panels[0].kind, 'iframe')
assert.ok(registrations.panels[0].url.endsWith('/assets/control.html'), 'panel points to control.html')

assert.equal(registrations.settingsTabs.length, 1, 'settings tab registered')
assert.equal(registrations.settingsTabs[0].id, 'voice')

assert.ok(registrations.hooks.has('tool.completed'), 'progress hook registered')
assert.ok(registrations.hooks.has('turn.completed'), 'turn hook registered')

assert.equal(registrations.transforms.length, 1, 'message transform registered')
const transformResult = registrations.transforms[0].transform([], {
  sessionId: 's1',
  workdir: '/tmp',
  model: 'test',
  systemPrompt: 'SYSTEME',
})
assert.ok(transformResult.systemPrompt.includes('<!-- say:'), 'transform injects the spoken summary instruction')

const frame = registrations.rpc.get('voice.frame')({ sessionId: 'session-42' }, {})
assert.equal(frame.content.type, 'iframe')
assert.ok(frame.content.url.includes('session=session-42'), 'frame url carries the session id')

const settings = registrations.rpc.get('voice.settings')({}, {})
assert.equal(settings.serviceUrl, 'http://127.0.0.1:8791')

const progress = registrations.rpc.get('voice.progress')({ since: 0 }, {})
assert.ok(Array.isArray(progress.lines), 'progress rpc returns a list')

registrations.hooks.get('tool.completed')({
  event: 'tool.completed',
  sessionId: 's1',
  timestamp: new Date().toISOString(),
  data: { toolName: 'edit_file', args: { path: 'src/index.ts' } },
})
const afterHook = registrations.rpc.get('voice.progress')({ since: 0 }, {})
assert.equal(afterHook.lines.length, 1)
assert.equal(afterHook.lines[0], 'je modifie index.ts.')

const initialState = await registrations.rpc.get('voice.state')({}, {})
assert.equal(initialState.sttEnabled, true, 'dictation enabled by default')
assert.equal(initialState.ttsEnabled, true, 'speech enabled by default')
assert.equal(initialState.settings.serviceUrl, 'http://127.0.0.1:8791')

const afterToggle = await registrations.rpc.get('voice.setToggle')({ target: 'tts', value: false }, {})
assert.equal(afterToggle.ttsEnabled, false, 'tts toggle persisted')
assert.equal(storageData.get('toggles.ttsEnabled'), false, 'tts toggle stored')

const transformDisabled = registrations.transforms[0].transform([], {
  sessionId: 's1',
  workdir: '/tmp',
  model: 'test',
  systemPrompt: 'SYSTEME',
})
assert.equal(transformDisabled.systemPrompt, undefined, 'no spoken instruction when speech is disabled')

const frameDisabled = registrations.rpc.get('voice.frame')({ sessionId: 'session-42' }, {})
assert.ok(frameDisabled.content.url.includes('tts=0'), 'frame reflects disabled speech')
assert.ok(frameDisabled.content.url.includes('stt=1'), 'frame keeps dictation enabled')

const localService = await registrations.rpc.get('voice.service')({ action: 'status' }, {})
assert.equal(typeof localService.ok, 'boolean', 'service action returns a status')

const record = await registrations.rpc.get('voice.recordSpoken')({ text: 'Bonjour à l’oral.' }, {})
assert.equal(record.ok, true)
const last = await registrations.rpc.get('voice.lastSpoken')({}, {})
assert.equal(last.text, 'Bonjour à l’oral.', 'spoken text is kept for preview')

console.log('plugin verification OK')
