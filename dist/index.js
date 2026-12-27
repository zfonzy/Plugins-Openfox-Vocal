// src/control.ts
import { execFile } from "child_process";
var DEFAULT_TOGGLES = {
  sttEnabled: true,
  ttsEnabled: true,
  conversation: true,
  pluginEnabled: true
};
var STT_KEY = "toggles.sttEnabled";
var TTS_KEY = "toggles.ttsEnabled";
var CONVERSATION_KEY = "toggles.conversation";
var PLUGIN_KEY = "toggles.pluginEnabled";
function storedFlag(value, fallback) {
  if (value === void 0 || value === null) return fallback;
  if (value === false || value === "false" || value === 0 || value === "0") return false;
  return value === true || value === "true" || value === 1 || value === "1";
}
function readToggles(store) {
  return {
    sttEnabled: storedFlag(store.get(STT_KEY), DEFAULT_TOGGLES.sttEnabled),
    ttsEnabled: storedFlag(store.get(TTS_KEY), DEFAULT_TOGGLES.ttsEnabled),
    conversation: true,
    pluginEnabled: storedFlag(store.get(PLUGIN_KEY), DEFAULT_TOGGLES.pluginEnabled)
  };
}
function writeToggle(store, target, value) {
  if (target === "stt") store.set(STT_KEY, value);
  else if (target === "tts") store.set(TTS_KEY, value);
  else if (target === "plugin") store.set(PLUGIN_KEY, value);
  else store.set(CONVERSATION_KEY, value);
  return readToggles(store);
}
function setPluginRunning(store, running) {
  return writeToggle(store, "plugin", running);
}
function toggleValue(toggles, target) {
  if (target === "stt") return toggles.sttEnabled;
  if (target === "tts") return toggles.ttsEnabled;
  if (target === "plugin") return toggles.pluginEnabled;
  return toggles.conversation;
}
function recognitionOpen(toggles) {
  return toggles.pluginEnabled && toggles.sttEnabled;
}
var UNIT = "openfox-voice.service";
function isLocalServiceUrl(serviceUrl) {
  try {
    const url = new URL(serviceUrl);
    return ["127.0.0.1", "localhost", "::1", "0.0.0.0"].includes(url.hostname);
  } catch {
    return false;
  }
}
function runServiceAction(action, unit = UNIT, timeoutMs = 2e4) {
  if (!["status", "start", "stop", "restart"].includes(action)) {
    return Promise.resolve({ ok: false, output: `action inconnue: ${action}` });
  }
  const run = (systemctlAction) => new Promise((resolve) => {
    execFile(
      "systemctl",
      ["--user", systemctlAction, unit, "--no-pager", "--quiet"],
      { timeout: timeoutMs },
      (error, stdout, stderr) => {
        const output = `${stdout ?? ""}${stderr ?? ""}`.trim();
        if (error) {
          resolve({ ok: false, output: output || error.message });
          return;
        }
        resolve({ ok: true, output });
      }
    );
  });
  if (action === "start" || action === "restart") {
    return run("reset-failed").then(() => run(action));
  }
  return run(action);
}

// src/service.ts
async function fetchHealth(baseUrl, timeoutMs = 4e3) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/health`, { signal: controller.signal });
    if (!response.ok) return { ok: false, reachable: true, error: `HTTP ${response.status}` };
    const payload = await response.json();
    return {
      ok: payload.ok === true,
      reachable: true,
      ready: payload.ready === true,
      cuda: payload.cuda === true,
      gpu: payload.gpu ?? null,
      stt: payload.stt ?? void 0,
      tts: payload.tts ?? void 0,
      version: payload.version ?? void 0,
      lastError: payload.last_error ?? null
    };
  } catch (error) {
    return { ok: false, reachable: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}
function buildFrameUrl(options) {
  const params = new URLSearchParams({
    session: options.sessionId,
    service: options.serviceUrl,
    language: options.language,
    voice: options.voice,
    speed: String(options.speed),
    read: options.readReplies ? "1" : "0",
    readcode: options.readCode ? "1" : "0",
    hotkey: options.hotkey,
    mic: options.inputDevice || "",
    sens: String(options.sensitivity ?? 1),
    silence: String(options.silenceMs),
    maxseconds: String(options.maxSeconds),
    stt: options.sttEnabled === false ? "0" : "1",
    tts: options.ttsEnabled === false ? "0" : "1",
    conv: options.conversation ? "1" : "0",
    plugin: options.pluginEnabled === false ? "0" : "1"
  });
  const base = options.assetBase.replace(/\/+$/, "");
  const assetPath = base.endsWith("/assets") ? base : `${base}/assets`;
  return `${assetPath}/assets/voice.html?${params.toString()}`;
}
function standbyTurn() {
  return { phase: "standby", micOpen: true, synthesisAllowed: true };
}
function advanceTurn(turn, event) {
  if (event === "stop" || event === "speak-end" || event === "error") return standbyTurn();
  if (event === "capture") return { phase: "processing", micOpen: false, synthesisAllowed: false };
  if (event === "reply") return { phase: "reply", micOpen: true, synthesisAllowed: true };
  if (event === "speak") return { phase: "speaking", micOpen: true, synthesisAllowed: true };
  return turn;
}

// src/settings.ts
var DEFAULT_SETTINGS = {
  serviceUrl: "http://127.0.0.1:8791",
  assetBase: "/api/plugins/openfox-voice/assets",
  language: "fr",
  voice: "piper-siwis",
  speed: 1.1,
  readReplies: true,
  readCode: false,
  hotkey: "ctrl+shift+space",
  inputDevice: "",
  sensitivity: 1,
  silenceMs: 450,
  maxSeconds: 300
};
var clamp = (value, min, max) => Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
function normalizeBaseUrl(raw) {
  const fallback = DEFAULT_SETTINGS.serviceUrl;
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  const trimmed = raw.trim().replace(/\/+$/, "");
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return fallback;
    return `${url.origin}${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return fallback;
  }
}
function normalizeAssetBase(raw) {
  if (typeof raw !== "string" || !raw.trim()) return DEFAULT_SETTINGS.assetBase;
  const base = raw.trim().replace(/\/+$/, "");
  return base.endsWith("/assets") ? base : `${base}/assets`;
}
function normalizeSettings(raw) {
  const values = raw ?? {};
  const requestedMaxSeconds = Number(values.maxSeconds ?? DEFAULT_SETTINGS.maxSeconds);
  return {
    serviceUrl: normalizeBaseUrl(values.serviceUrl),
    assetBase: normalizeAssetBase(values.assetBase),
    language: typeof values.language === "string" && values.language.trim() ? values.language.trim() : "fr",
    voice: typeof values.voice === "string" && values.voice.trim() ? values.voice.trim() : DEFAULT_SETTINGS.voice,
    speed: clamp(Number(values.speed ?? DEFAULT_SETTINGS.speed), 0.5, 2),
    readReplies: values.readReplies === void 0 ? true : values.readReplies === true || values.readReplies === "true",
    readCode: values.readCode === true || values.readCode === "true",
    hotkey: typeof values.hotkey === "string" && values.hotkey.trim() ? values.hotkey.trim() : DEFAULT_SETTINGS.hotkey,
    inputDevice: typeof values.inputDevice === "string" ? values.inputDevice.trim() : "",
    sensitivity: clamp(Number(values.sensitivity ?? DEFAULT_SETTINGS.sensitivity), 0.5, 3),
    silenceMs: clamp(Number(values.silenceMs ?? DEFAULT_SETTINGS.silenceMs), 300, 450),
    maxSeconds: clamp([30, 90, 120, 200].includes(requestedMaxSeconds) ? DEFAULT_SETTINGS.maxSeconds : requestedMaxSeconds, 5, 300)
  };
}
var settingsSchema = {
  fields: [
    {
      key: "serviceUrl",
      type: "text",
      label: { en: "Voice service URL", fr: "URL du service vocal" },
      description: {
        en: "Local HTTP endpoint of the OpenFox Voice service (Python).",
        fr: "Adresse HTTP locale du service OpenFox Voice (Python)."
      },
      default: DEFAULT_SETTINGS.serviceUrl,
      placeholder: "http://127.0.0.1:8791",
      required: true
    },
    {
      key: "language",
      type: "select",
      label: { en: "Spoken language", fr: "Langue parl\xE9e" },
      default: "fr",
      options: [
        { value: "fr", label: { en: "French", fr: "Fran\xE7ais" } },
        { value: "en", label: { en: "English", fr: "Anglais" } },
        { value: "auto", label: { en: "Automatic", fr: "Automatique" } }
      ]
    },
    {
      key: "voice",
      type: "select",
      label: { en: "Voice", fr: "Voix" },
      default: DEFAULT_SETTINGS.voice,
      options: [
        { value: "piper-siwis", label: { en: "Piper Siwis", fr: "Piper Siwis" } },
        { value: "estelle", label: { en: "Pocket Estelle", fr: "Pocket Estelle" } },
        { value: "louis", label: { en: "Canora Louis", fr: "Canora Louis" } }
      ]
    },
    {
      key: "speed",
      type: "number",
      label: { en: "Speech speed", fr: "Vitesse de lecture" },
      default: 1
    },
    {
      key: "readReplies",
      type: "boolean",
      label: { en: "Voice replies", fr: "R\xE9ponses \xE0 voix haute" },
      default: true
    },
    {
      key: "readCode",
      type: "boolean",
      label: { en: "Read code blocks", fr: "Lire les blocs de code" },
      default: false
    },
    {
      key: "hotkey",
      type: "text",
      label: { en: "Microphone shortcut", fr: "Raccourci du micro" },
      default: DEFAULT_SETTINGS.hotkey
    },
    {
      key: "inputDevice",
      type: "text",
      label: { en: "Microphone device id", fr: "Identifiant du microphone" },
      default: ""
    },
    {
      key: "sensitivity",
      type: "number",
      label: { en: "Microphone sensitivity", fr: "Sensibilit\xE9 du micro" },
      description: {
        en: "Higher values require a stronger voice signal.",
        fr: "Une valeur plus \xE9lev\xE9e demande un signal vocal plus fort."
      },
      default: 1
    },
    {
      key: "silenceMs",
      type: "number",
      label: { en: "Silence before auto-stop (ms)", fr: "Silence avant arr\xEAt auto (ms)" },
      default: DEFAULT_SETTINGS.silenceMs
    },
    {
      key: "maxSeconds",
      type: "number",
      label: { en: "Maximum recording (s)", fr: "Dur\xE9e maximale d\u2019enregistrement (s)" },
      default: DEFAULT_SETTINGS.maxSeconds
    }
  ]
};

// src/spoken.ts
function textFromMessageSegments(segments) {
  if (!Array.isArray(segments)) return "";
  return segments.filter(
    (segment) => Boolean(segment) && typeof segment === "object" && segment.type === "text" && typeof segment.content === "string"
  ).map((segment) => segment.content.trim()).filter(Boolean).join("\n").trim();
}
var HTML_COMMENT_SUMMARY = /<!--\s*say\s*:\s*([\s\S]*?)-->/i;
var TAG_SUMMARY = /<say>([\s\S]*?)<\/say>/i;
function extractSpokenSummary(content) {
  if (!content) return null;
  const match = HTML_COMMENT_SUMMARY.exec(content) ?? TAG_SUMMARY.exec(content);
  if (!match) return null;
  const summary = match[1].replace(/[ \t]+/g, " ").trim();
  return summary.length > 0 ? summary : null;
}
function stripSpokenSummary(content) {
  if (!content) return "";
  return content.replace(/<!--\s*say\s*:\s*[\s\S]*?-->/gi, "").replace(/<say>[\s\S]*?<\/say>/gi, "").replace(/\n{3,}/g, "\n\n").trim();
}
var THINK_BLOCK = /<(think|thought|redacted_thinking|reasoning)>[\s\S]*?<\/\1>/gi;
var THOUGHT_SECTION = /(?:^|\n)#{0,6}\s*(pens[ée]e|thought|reasoning)\b[^\n]*\n[\s\S]*?(?=\n#{1,6}\s|$)/gi;
var FINAL_HEADING = /(?:^|\n)#{1,6}\s*(réponse finale|réponse|answer|final)\b/i;
function stripThought(content) {
  if (!content) return "";
  let text = content.replace(THINK_BLOCK, "");
  const finalAt = text.search(FINAL_HEADING);
  if (finalAt >= 0) {
    text = text.slice(finalAt).replace(/^\n?#{1,6}\s*(réponse finale|réponse|answer|final)\b[^\n]*/i, "");
  } else {
    text = text.replace(THOUGHT_SECTION, "\n");
  }
  return text;
}
function prepareUserUtterance(text) {
  return text.replace(/\s+/g, " ").trim();
}
function speechForReply(content, maxLines = 0) {
  const limited = (lines2) => maxLines > 0 ? lines2.slice(0, maxLines) : lines2;
  const explicit = extractSpokenSummary(content);
  if (explicit) return limited(explicit.split("\n")).join("\n").trim();
  const cleaned = stripSpokenSummary(stripThought(content)).replace(/```[\s\S]*?```/g, "");
  const lines = cleaned.split("\n").map((line) => line.trim()).filter((line) => line && !/^(builder|plan|build)\b/i.test(line)).filter((line) => !/builder\s*[·.•-]?\s*rappel/i.test(line)).filter((line) => !/system\s*prompt/i.test(line)).filter((line) => !line.startsWith("```") && !/^\s*[-*+]\s+`/.test(line));
  return limited(lines).join("\n").trim();
}
function summarizeForSpeech(content, maxLength = 320) {
  const summary = extractSpokenSummary(content);
  if (summary) return summary;
  const withoutSummary = stripSpokenSummary(content);
  const paragraphs = withoutSummary.split(/\n{2,}/).map((block) => block.trim()).filter((block) => block.length > 0 && !block.startsWith("```"));
  const first = paragraphs[0] ?? "";
  const flat = first.replace(/[#>*_`|-]/g, " ").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  return flat.length > maxLength ? `${flat.slice(0, maxLength).trim()}\u2026` : flat;
}

// src/replies.ts
var ReplyBus = class {
  pending = /* @__PURE__ */ new Map();
  seen = /* @__PURE__ */ new Set();
  suppressed = /* @__PURE__ */ new Set();
  notBefore = /* @__PURE__ */ new Map();
  queue = [];
  cursor = 0;
  stage(sessionId, messageId, text, at = Date.now(), replace = false) {
    const key = `${sessionId}:${messageId}`;
    if (!sessionId || !messageId || !text.trim() || this.seen.has(key)) return false;
    if (at < (this.notBefore.get(sessionId) ?? 0)) return false;
    if (this.suppressed.has(sessionId)) return false;
    this.seen.add(key);
    this.rememberSeen(key);
    const pending = replace ? [] : this.pending.get(sessionId) ?? [];
    pending.push({ messageId, text: text.trim(), at });
    this.pending.set(sessionId, pending);
    return true;
  }
  publish(sessionId) {
    const pending = this.pending.get(sessionId);
    const next = pending?.shift();
    if (pending?.length) this.pending.set(sessionId, pending);
    else this.pending.delete(sessionId);
    if (!next || this.suppressed.has(sessionId)) return null;
    const reply = {
      id: ++this.cursor,
      messageId: next.messageId,
      sessionId,
      text: next.text,
      at: next.at
    };
    this.queue.push(reply);
    if (this.queue.length > 50) this.queue.shift();
    return reply;
  }
  publishAll(sessionId) {
    const published = [];
    while (this.pending.get(sessionId)?.length) {
      const reply = this.publish(sessionId);
      if (reply) published.push(reply);
    }
    return published;
  }
  suppress(sessionId) {
    if (!sessionId) return;
    this.suppressed.add(sessionId);
    this.pending.delete(sessionId);
    this.queue = this.queue.filter((reply) => reply.sessionId !== sessionId);
  }
  resume(sessionId, at = 0) {
    this.suppressed.delete(sessionId);
    this.notBefore.set(sessionId, at);
    this.pending.delete(sessionId);
  }
  drain(sessionId, since, initialize = false) {
    const cursor = this.cursor;
    if (initialize || !sessionId || this.suppressed.has(sessionId)) return { items: [], cursor };
    return {
      items: this.queue.filter((reply) => reply.sessionId === sessionId && reply.id > since),
      cursor
    };
  }
  clear(sessionId) {
    if (sessionId) {
      this.pending.delete(sessionId);
      this.suppressed.delete(sessionId);
      this.notBefore.delete(sessionId);
      this.queue = this.queue.filter((reply) => reply.sessionId !== sessionId);
      this.cursor = this.queue.reduce((max, reply) => Math.max(max, reply.id), 0);
      return;
    }
    this.pending.clear();
    this.seen.clear();
    this.suppressed.clear();
    this.notBefore.clear();
    this.queue = [];
    this.cursor = 0;
  }
  rememberSeen(key) {
    if (this.seen.size <= 200) return;
    const oldest = this.seen.values().next().value;
    if (oldest) this.seen.delete(oldest);
  }
};

// src/submissions.ts
var SubmissionGuard = class {
  submissions = /* @__PURE__ */ new Map();
  limit;
  constructor(limit = 50) {
    this.limit = Math.max(1, limit);
  }
  run(id, submit) {
    const existing = this.submissions.get(id);
    if (existing) return existing;
    const promise = submit();
    this.submissions.set(id, promise);
    if (this.submissions.size > this.limit) {
      const oldest = this.submissions.keys().next().value;
      if (oldest) this.submissions.delete(oldest);
    }
    return promise;
  }
  clear() {
    this.submissions.clear();
  }
};

// src/index.ts
var replyBus = new ReplyBus();
var submissions = new SubmissionGuard();
var lastHealthError = null;
function currentSettings(readSettings) {
  try {
    return normalizeSettings(readSettings());
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}
function sessionIdFrom(params, context) {
  if (typeof params.sessionId === "string" && params.sessionId) return params.sessionId;
  return typeof context?.sessionId === "string" ? context.sessionId : "";
}
async function renderSpeech(serviceUrl, text, readCode) {
  const response = await fetch(`${serviceUrl.replace(/\/+$/, "")}/render`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text,
      format: "markdown",
      options: { read_code: readCode }
    })
  });
  if (!response.ok) throw new Error(`render HTTP ${response.status}`);
  const payload = await response.json();
  return typeof payload.spoken === "string" ? payload.spoken.trim() : "";
}
function register(registry) {
  const logger = registry.context.logger;
  const store = registry.context.storage;
  const publish = registry.context.publish.bind(registry.context);
  const notify = registry.context.notify.bind(registry.context);
  const version = registry.context.version;
  let turn = standbyTurn();
  const finalReplies = /* @__PURE__ */ new Map();
  registry.registerSettings(settingsSchema);
  const initialSettings = currentSettings(() => registry.context.settings("global"));
  let cachedSettings = initialSettings;
  const getSettings = () => cachedSettings;
  for (const asset of [
    "assets/voice.html",
    "assets/voice.js",
    "assets/voice.css",
    "assets/runtime.js",
    "assets/voice-worklet.js",
    "assets/rnnoise.js",
    "assets/rnnoise-worklet.js",
    "assets/rnnoise.wasm",
    "assets/rnnoise_simd.wasm",
    "assets/control.html",
    "assets/control.js",
    "assets/control.css"
  ]) {
    registry.registerAsset(asset);
  }
  registry.registerRpc("voice.settings", () => getSettings());
  registry.registerRpc("voice.state", async () => {
    const current = getSettings();
    return { ...readToggles(store), settings: current, health: await fetchHealth(current.serviceUrl) };
  });
  function publishState() {
    publish(void 0, "voice.state", {
      toggles: readToggles(store),
      settings: getSettings(),
      at: Date.now()
    });
  }
  registry.registerRpc("voice.setToggle", (params) => {
    const raw = String(params.target ?? "stt");
    const target = raw === "tts" || raw === "plugin" ? raw : "stt";
    const current = readToggles(store);
    const flip = params.value === "toggle";
    const requested = params.value !== false && params.value !== "false";
    const value = flip ? !toggleValue(current, target) : requested;
    const toggles = writeToggle(store, target, value);
    publishState();
    logger.info("Voice toggle updated", { target, value });
    return toggles;
  });
  registry.registerRpc("voice.settingsChanged", (params) => {
    if (params.settings && typeof params.settings === "object") {
      cachedSettings = normalizeSettings(params.settings);
    }
    publishState();
    return { ok: true, settings: getSettings() };
  });
  registry.registerRpc("voice.turn", (params) => {
    const event = String(params.event ?? "");
    if (["capture", "reply", "speak", "speak-end", "stop", "error"].includes(event)) {
      turn = advanceTurn(turn, event);
    }
    return turn;
  });
  registry.registerRpc("voice.submit", async (params, context) => {
    const phrase = prepareUserUtterance(typeof params.text === "string" ? params.text : "");
    const sessionId = sessionIdFrom(params, context);
    const utteranceId = typeof params.utteranceId === "string" && params.utteranceId ? params.utteranceId : "";
    if (!phrase) return { ok: false, error: "vide", text: "" };
    if (!utteranceId) return { ok: false, error: "utterance", text: phrase };
    const toggles = readToggles(store);
    if (!recognitionOpen(toggles)) return { ok: false, error: toggles.pluginEnabled ? "micro" : "arr\xEAt\xE9", text: phrase };
    if (!sessionId) return { ok: false, error: "session", text: phrase };
    finalReplies.delete(sessionId);
    return submissions.run(`${sessionId}:${utteranceId}`, async () => {
      turn = advanceTurn(turn, "capture");
      logger.info("Voice transcript accepted for authenticated browser delivery", { sessionId, utteranceId, chars: phrase.length });
      return { ok: true, delivery: "browser", text: phrase };
    });
  });
  registry.registerRpc("voice.stop", (params, context) => {
    const sessionId = sessionIdFrom(params, context);
    finalReplies.delete(sessionId);
    replyBus.clear(sessionId);
    replyBus.suppress(sessionId);
    turn = standbyTurn();
    store.set("lastSpoken.text", "");
    store.set("lastSpoken.at", 0);
    store.set("lastSpoken.messageId", "");
    return { ok: true, taskCancelled: false };
  });
  registry.registerRpc("voice.resumeReplies", (params, context) => {
    const sessionId = sessionIdFrom(params, context);
    const at = typeof params.at === "number" ? params.at : Date.now();
    replyBus.resume(sessionId, at);
    return { ok: true };
  });
  registry.registerRpc("voice.replies", (params, context) => {
    const sessionId = sessionIdFrom(params, context);
    return replyBus.drain(
      sessionId,
      Number(params.since ?? 0),
      params.initialize === true || params.initialize === "true"
    );
  });
  registry.registerRpc("voice.prepareSpeech", async (params) => {
    const settings = getSettings();
    const raw = typeof params.text === "string" ? params.text : "";
    const cleaned = speechForReply(raw);
    if (!cleaned) return { text: "" };
    const text = await renderSpeech(
      settings.serviceUrl,
      cleaned,
      params.readCode === true || settings.readCode
    );
    return { text };
  });
  registry.registerRpc("voice.plugin", async (params) => {
    const settings = getSettings();
    const action = String(params.action ?? "status");
    let service = { ok: true, output: "" };
    if (action === "stop" || action === "start" || action === "restart") {
      setPluginRunning(store, action !== "stop");
      finalReplies.clear();
      replyBus.clear();
      submissions.clear();
      store.set("lastSpoken.text", "");
      store.set("lastSpoken.at", 0);
      if (isLocalServiceUrl(settings.serviceUrl)) service = await runServiceAction(action);
      publishState();
    }
    logger.info("Voice plugin power", { action, serviceOk: service.ok });
    return { action, ok: service.ok, output: service.output, ...readToggles(store) };
  });
  registry.registerRpc("voice.recordSpoken", (params) => {
    const text = typeof params.text === "string" ? params.text.slice(0, 2e4) : "";
    if (!text) return { ok: false };
    store.set("lastSpoken.text", text);
    store.set("lastSpoken.at", Date.now());
    store.set("lastSpoken.messageId", typeof params.messageId === "string" ? params.messageId : "");
    return { ok: true, chars: text.length };
  });
  registry.registerRpc("voice.heartbeat", () => {
    store.set("heartbeat.at", Date.now());
    store.set("heartbeat.version", version);
    return { ok: true };
  });
  registry.registerRpc("voice.lastSpoken", () => ({
    text: typeof store.get("lastSpoken.text") === "string" ? store.get("lastSpoken.text") : "",
    at: typeof store.get("lastSpoken.at") === "number" ? store.get("lastSpoken.at") : 0,
    messageId: typeof store.get("lastSpoken.messageId") === "string" ? store.get("lastSpoken.messageId") : ""
  }));
  registry.registerRpc("voice.service", async (params) => {
    const settings = getSettings();
    if (!isLocalServiceUrl(settings.serviceUrl)) return { ok: false, output: "service non local : action refus\xE9e" };
    return runServiceAction(String(params.action ?? "status"));
  });
  registry.registerRpc("voice.status", async () => {
    const settings = getSettings();
    const health = await fetchHealth(settings.serviceUrl);
    lastHealthError = health.ok ? null : health.error ?? health.lastError ?? "service indisponible";
    return { ...health, serviceUrl: settings.serviceUrl };
  });
  registry.registerRpc("voice.preview", (params) => {
    const text = typeof params.text === "string" && params.text.trim() ? params.text : "Bonjour, la voix locale fonctionne.";
    return { text: summarizeForSpeech(text), settings: getSettings() };
  });
  registry.registerRpc("voice.frame", (params, context) => {
    const settings = getSettings();
    const sessionId = sessionIdFrom(params, context);
    if (!sessionId) {
      const node2 = {
        type: "callout",
        tone: "neutral",
        text: { en: "Open voice session to dictate.", fr: "Ouvre une session pour dicter." }
      };
      return { content: node2 };
    }
    const toggles = readToggles(store);
    const node = {
      type: "iframe",
      url: buildFrameUrl({
        assetBase: settings.assetBase,
        sessionId,
        serviceUrl: settings.serviceUrl,
        language: settings.language,
        voice: settings.voice,
        speed: settings.speed,
        readReplies: settings.readReplies && toggles.ttsEnabled,
        readCode: settings.readCode,
        hotkey: settings.hotkey,
        inputDevice: settings.inputDevice,
        sensitivity: settings.sensitivity,
        silenceMs: settings.silenceMs,
        maxSeconds: settings.maxSeconds,
        sttEnabled: toggles.pluginEnabled && toggles.sttEnabled,
        ttsEnabled: toggles.pluginEnabled && toggles.ttsEnabled,
        conversation: toggles.pluginEnabled,
        pluginEnabled: toggles.pluginEnabled
      }),
      height: 84,
      width: "100%"
    };
    return { content: node };
  });
  registry.registerUiComponent({
    id: "voice-bar",
    zone: "composer.toolbar",
    position: "inside",
    order: 5,
    visibleWhen: { hasSession: true },
    component: {
      type: "text",
      text: { en: "Voice ready", fr: "Voix pr\xEAte" },
      muted: true
    },
    contentSource: { kind: "rpc", method: "voice.frame" }
  });
  registry.registerUiAction({
    id: "voice-settings",
    slot: "session.header.actions",
    label: { en: "Voice", fr: "Voix" },
    icon: "mic",
    variant: "ghost",
    tooltip: { en: "Voice settings", fr: "R\xE9glages de la voix" },
    onActivate: { kind: "openSettings", tab: "plugin:openfox-voice:voice" }
  });
  registry.registerUiAction({
    id: "voice-control",
    slot: "session.header.actions",
    label: { en: "Voice control", fr: "Pilotage vocal" },
    icon: "sliders",
    variant: "ghost",
    tooltip: { en: "Voice control panel", fr: "Panneau de pilotage vocal" },
    onActivate: { kind: "openPanel", panelId: "voice-control" }
  });
  registry.registerUiPanel({
    id: "voice-control",
    title: { en: "Voice control", fr: "Pilotage vocal" },
    size: "md",
    kind: "iframe",
    url: "control.html"
  });
  registry.registerSettingsTab({
    id: "voice",
    label: { en: "Voice", fr: "Voix" },
    icon: "mic",
    order: 70,
    content: [
      {
        type: "callout",
        tone: "info",
        title: { en: "Local speech engine", fr: "Moteur vocal local" },
        text: {
          en: "Install the Python service from service/install.sh, then check its status.",
          fr: "Installe le service Python depuis service/install.sh, puis v\xE9rifie son \xE9tat."
        }
      },
      {
        type: "details",
        title: { en: "How it works", fr: "Comment \xE7a marche" },
        children: [
          {
            type: "text",
            text: {
              en: "Voice input interrupts speech. Stop only mutes playback; a new question is sent once and each final assistant reply is read once.",
              fr: "La parole interrompt la voix. Stop coupe seulement la lecture ; une nouvelle question est envoy\xE9e une fois et chaque r\xE9ponse finale est lue une fois."
            },
            muted: true
          }
        ]
      }
    ]
  });
  registry.registerRpc("voice.stageReply", (params) => {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const messageId = typeof params.messageId === "string" ? params.messageId : "";
    const role = typeof params.role === "string" ? params.role : "";
    const text = typeof params.text === "string" ? params.text : "";
    const streaming = params.streaming === true;
    if (role !== "assistant" || streaming || !readToggles(store).pluginEnabled) return { ok: false };
    const staged = replyBus.stage(sessionId, messageId, text);
    if (staged) replyBus.publishAll(sessionId);
    return { ok: staged };
  });
  function publishFinalReply(sessionId, messageId, text) {
    if (!sessionId || !messageId || !text || !readToggles(store).pluginEnabled) return;
    const staged = replyBus.stage(sessionId, messageId, text, Date.now(), true);
    finalReplies.delete(sessionId);
    if (!staged) return;
    replyBus.publishAll(sessionId);
    publish(void 0, "voice.reply.ready", { sessionId, messageId });
  }
  function publishCompletedReply(payload, expectedReason) {
    const data = payload.data ?? {};
    const reason = typeof data.reason === "string" ? data.reason : "";
    if (reason !== expectedReason || !payload.sessionId || !readToggles(store).pluginEnabled) return;
    const final = finalReplies.get(payload.sessionId);
    if (!final) return;
    if (typeof data.messageId === "string" && data.messageId !== final.messageId) {
      finalReplies.delete(payload.sessionId);
      return;
    }
    publishFinalReply(payload.sessionId, final.messageId, final.text);
  }
  registry.registerHook("message.created", (payload) => {
    const data = payload.data ?? {};
    const messageId = typeof data.messageId === "string" ? data.messageId : "";
    const role = typeof data.role === "string" ? data.role : "";
    const segments = Array.isArray(data.segments) ? data.segments : [];
    const text = textFromMessageSegments(segments);
    if (!messageId || !payload.sessionId || data.partial === true || !text) return;
    if (role && role !== "assistant") return;
    if (!readToggles(store).pluginEnabled) return;
    const hasToolCalls = segments.some((segment) => Boolean(segment) && typeof segment === "object" && segment.type === "tool_call");
    if (hasToolCalls) {
      finalReplies.set(payload.sessionId, { messageId, text });
      return;
    }
    publishFinalReply(payload.sessionId, messageId, text);
  });
  registry.registerHook("turn.completed", (payload) => {
    publishCompletedReply(payload, "complete");
  });
  registry.registerHook("workflow.step.completed", (payload) => {
    publishCompletedReply(payload, "step_done");
  });
  registry.registerHook("session.created", (payload) => {
    finalReplies.delete(payload.sessionId);
    replyBus.clear(payload.sessionId);
  });
  void (async () => {
    const settings = getSettings();
    const health = await fetchHealth(settings.serviceUrl);
    if (!health.ok) {
      notify({
        title: { en: "Voice service unreachable", fr: "Service vocal injoignable" },
        body: {
          en: `Start the local service (${settings.serviceUrl}) to enable dictation.`,
          fr: `D\xE9marre le service local (${settings.serviceUrl}) pour activer la dict\xE9e.`
        },
        level: "warning"
      });
      return;
    }
    logger.info("Voice service online", { gpu: health.gpu, model: health.stt?.model, voice: health.tts?.voice });
  })().catch((error) => {
    logger.warn("Voice startup check failed", { error: String(error), lastHealthError });
  });
}
function deactivate() {
  replyBus.clear();
  submissions.clear();
}
var definition = { register, deactivate };
var index_default = definition;
export {
  deactivate,
  index_default as default,
  register
};
