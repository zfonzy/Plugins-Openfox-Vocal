// src/progress.ts
var FILE_TOOLS = {
  read_file: "je lis",
  write_file: "j'\xE9cris",
  edit_file: "je modifie",
  apply_patch: "j'applique un correctif dans"
};
var SIMPLE_TOOLS = {
  run_command: "je lance une commande",
  web_search: "je cherche sur le web",
  web_fetch: "je consulte une page web",
  call_sub_agent: "je d\xE9l\xE8gue \xE0 un sous-agent",
  session_metadata: "je mets \xE0 jour le suivi",
  project_tasks: "je mets \xE0 jour le tableau des t\xE2ches",
  dev_server: "je manipule le serveur de d\xE9veloppement",
  workspace: "je change d\u2019espace de travail",
  load_skill: "je charge une comp\xE9tence",
  ask_user: "je pose une question"
};
var PAST_FORMS = {
  read_file: "lu",
  write_file: "\xE9crit",
  edit_file: "modifi\xE9",
  apply_patch: "corrig\xE9",
  run_command: "lanc\xE9 une commande",
  web_search: "cherch\xE9 sur le web",
  web_fetch: "consult\xE9 une page",
  call_sub_agent: "d\xE9l\xE9gu\xE9 \xE0 un sous-agent"
};
function basename(path) {
  const parts = path.split("/");
  return parts[parts.length - 1] ?? path;
}
function describeToolCall(toolName, args = {}) {
  const normalized = toolName.trim();
  const fileTool = FILE_TOOLS[normalized];
  if (fileTool) {
    const path = args.path ?? args.filePath ?? args.file ?? args.target;
    if (typeof path === "string" && path.trim()) {
      return `${fileTool} ${basename(path.trim())}`;
    }
    return fileTool;
  }
  const simple = SIMPLE_TOOLS[normalized];
  if (simple) {
    if (normalized === "run_command" && typeof args.command === "string") {
      const command = args.command.trim().split(/\s+/).slice(0, 3).join(" ");
      return command ? `${simple} : ${command}` : simple;
    }
    return simple;
  }
  return `j\u2019utilise ${normalized.replace(/_/g, " ")}`;
}
function describeToolCallPast(toolName, args = {}) {
  const past = PAST_FORMS[toolName.trim()];
  if (!past) return "";
  const path = args.path ?? args.filePath ?? args.file ?? args.target;
  if (typeof path === "string" && path.trim() && past !== "lanc\xE9 une commande") {
    return `j\u2019ai ${past} ${basename(path.trim())}`;
  }
  return `j\u2019ai ${past}`;
}
function buildProgressLine(payloadData) {
  if (!payloadData) return null;
  const candidate = payloadData.toolName ?? payloadData.name ?? payloadData.tool ?? payloadData.toolCall?.name;
  if (!candidate || typeof candidate !== "string") return null;
  const rawArgs = payloadData.args ?? payloadData.arguments ?? payloadData.toolCall?.arguments ?? {};
  const args = typeof rawArgs === "string" ? safeParse(rawArgs) : rawArgs;
  return describeToolCall(candidate, args ?? {});
}
function safeParse(value) {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
function progressPhrase(line) {
  const cleaned = line.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.endsWith(".") ? cleaned : `${cleaned}.`;
}

// src/control.ts
import { execFile } from "child_process";
var DEFAULT_TOGGLES = {
  sttEnabled: true,
  ttsEnabled: true,
  conversation: true
};
var STT_KEY = "toggles.sttEnabled";
var TTS_KEY = "toggles.ttsEnabled";
var CONVERSATION_KEY = "toggles.conversation";
function readToggles(store) {
  const stt = store.get(STT_KEY);
  const tts = store.get(TTS_KEY);
  const conversation = store.get(CONVERSATION_KEY);
  return {
    sttEnabled: stt === void 0 || stt === null ? DEFAULT_TOGGLES.sttEnabled : stt === true || stt === "true",
    ttsEnabled: tts === void 0 || tts === null ? DEFAULT_TOGGLES.ttsEnabled : tts === true || tts === "true",
    conversation: true
  };
}
function writeToggle(store, target, value) {
  if (target === "stt") store.set(STT_KEY, value);
  else if (target === "tts") store.set(TTS_KEY, value);
  else store.set(CONVERSATION_KEY, value);
  return readToggles(store);
}
function toggleValue(toggles, target) {
  if (target === "stt") return toggles.sttEnabled;
  if (target === "tts") return toggles.ttsEnabled;
  return toggles.conversation;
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
  return new Promise((resolve) => {
    execFile(
      "systemctl",
      ["--user", action, unit, "--no-pager", "--quiet"],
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
}

// src/service.ts
async function fetchHealth(baseUrl, timeoutMs = 4e3) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/health`, { signal: controller.signal });
    if (!response.ok) {
      return { ok: false, reachable: true, error: `HTTP ${response.status}` };
    }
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
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reachable: false, error: message };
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
    autosend: options.autoSend ? "1" : "0",
    read: options.readReplies ? "1" : "0",
    readmode: options.readMode,
    readcode: options.readCode ? "1" : "0",
    progress: options.progressNotes ? "1" : "0",
    hotkey: options.hotkey,
    mic: options.inputDevice || "",
    sens: String(options.sensitivity ?? 1),
    wake: options.wakeWord || "",
    silence: String(options.silenceMs),
    maxseconds: String(options.maxSeconds),
    stt: options.sttEnabled === false ? "0" : "1",
    tts: options.ttsEnabled === false ? "0" : "1",
    conv: options.conversation ? "1" : "0"
  });
  const base = options.assetBase.replace(/\/+$/, "");
  return `${base}/assets/voice.html?${params.toString()}`;
}

// src/settings.ts
var DEFAULT_SETTINGS = {
  serviceUrl: "http://127.0.0.1:8791",
  assetBase: "/api/plugins/openfox-voice/assets",
  language: "fr",
  voice: "ff_siwis",
  speed: 1,
  autoSend: true,
  readReplies: true,
  readMode: "full",
  readCode: false,
  progressNotes: true,
  hotkey: "ctrl+shift+space",
  inputDevice: "",
  sensitivity: 1,
  wakeWord: "fox",
  silenceMs: 700,
  maxSeconds: 30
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
function normalizeSettings(raw) {
  const values = raw ?? {};
  const readMode = values.readMode === void 0 ? DEFAULT_SETTINGS.readMode : values.readMode === "summary" ? "summary" : "full";
  return {
    serviceUrl: normalizeBaseUrl(values.serviceUrl),
    assetBase: typeof values.assetBase === "string" && values.assetBase.trim() ? values.assetBase.trim().replace(/\/+$/, "") : DEFAULT_SETTINGS.assetBase,
    language: typeof values.language === "string" && values.language.trim() ? values.language.trim() : "fr",
    voice: typeof values.voice === "string" && values.voice.trim() ? values.voice.trim() : "ff_siwis",
    speed: clamp(Number(values.speed ?? DEFAULT_SETTINGS.speed), 0.5, 2),
    autoSend: values.autoSend === void 0 ? DEFAULT_SETTINGS.autoSend : values.autoSend === true || values.autoSend === "true",
    readReplies: values.readReplies === void 0 ? true : values.readReplies === true || values.readReplies === "true",
    readMode,
    readCode: values.readCode === true || values.readCode === "true",
    progressNotes: values.progressNotes === void 0 ? true : values.progressNotes === true || values.progressNotes === "true",
    hotkey: typeof values.hotkey === "string" && values.hotkey.trim() ? values.hotkey.trim() : DEFAULT_SETTINGS.hotkey,
    inputDevice: typeof values.inputDevice === "string" ? values.inputDevice.trim() : "",
    sensitivity: clamp(Number(values.sensitivity ?? DEFAULT_SETTINGS.sensitivity), 0.5, 3),
    wakeWord: typeof values.wakeWord === "string" ? values.wakeWord.trim() : DEFAULT_SETTINGS.wakeWord,
    silenceMs: clamp(Number(values.silenceMs ?? DEFAULT_SETTINGS.silenceMs), 300, 3e3),
    maxSeconds: clamp(Number(values.maxSeconds ?? DEFAULT_SETTINGS.maxSeconds), 5, 300)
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
      type: "text",
      label: { en: "Voice", fr: "Voix" },
      description: { en: "Kokoro voice id, e.g. ff_siwis.", fr: "Identifiant de voix Kokoro, ex. ff_siwis." },
      default: DEFAULT_SETTINGS.voice
    },
    {
      key: "speed",
      type: "number",
      label: { en: "Speech speed", fr: "Vitesse de lecture" },
      default: 1
    },
    {
      key: "autoSend",
      type: "boolean",
      label: { en: "Automatic validation", fr: "Validation automatique" },
      description: {
        en: "On: the transcript is sent as soon as you stop speaking. Off: it is inserted in the composer for review.",
        fr: "Activ\xE9 : la dict\xE9e est envoy\xE9e d\xE8s la fin de la parole. D\xE9sactiv\xE9 : elle est ins\xE9r\xE9e dans le champ pour relecture."
      },
      default: true
    },
    {
      key: "readReplies",
      type: "boolean",
      label: { en: "Voice replies", fr: "R\xE9ponses \xE0 voix haute" },
      default: true
    },
    {
      key: "readMode",
      type: "select",
      label: { en: "Reply length", fr: "Longueur de la r\xE9ponse" },
      description: {
        en: "Full: the written reply is read entirely (code announced). Summary: a short spoken summary is read instead.",
        fr: "Int\xE9gral : la r\xE9ponse \xE9crite est lue en entier (code annonc\xE9). R\xE9sum\xE9 : un court r\xE9sum\xE9 parl\xE9 est lu \xE0 la place."
      },
      default: "full",
      options: [
        { value: "full", label: { en: "Full reply (default)", fr: "R\xE9ponse compl\xE8te (par d\xE9faut)" } },
        { value: "summary", label: { en: "Short reply", fr: "R\xE9ponse courte (r\xE9sum\xE9)" } }
      ]
    },
    {
      key: "readCode",
      type: "boolean",
      label: { en: "Read code blocks", fr: "Lire les blocs de code" },
      default: false
    },
    {
      key: "progressNotes",
      type: "boolean",
      label: { en: "Speak progress notes", fr: "Annoncer la progression" },
      description: {
        en: "Short spoken updates while the agent runs tools.",
        fr: "Courtes annonces pendant l\u2019ex\xE9cution des outils."
      },
      default: true
    },
    {
      key: "hotkey",
      type: "text",
      label: { en: "Shortcut", fr: "Raccourci" },
      default: DEFAULT_SETTINGS.hotkey
    },
    {
      key: "inputDevice",
      type: "text",
      label: { en: "Microphone device id", fr: "Identifiant du microphone" },
      description: {
        en: "Leave empty for the browser default. Pick a device in the Voice control panel.",
        fr: "Laisser vide pour le micro par d\xE9faut du navigateur. Choisis un appareil dans le panneau de pilotage."
      },
      default: ""
    },
    {
      key: "sensitivity",
      type: "number",
      label: { en: "Microphone sensitivity", fr: "Sensibilit\xE9 du micro" },
      description: {
        en: "1 = normal. Raise it (1.5\u20132.5) if ambient noise or a TV keeps triggering the microphone.",
        fr: "1 = normal. Augmente (1,5\u20132,5) si le bruit ambiant ou une t\xE9l\xE9 d\xE9clenche le micro."
      },
      default: 1
    },
    {
      key: "wakeWord",
      type: "text",
      label: { en: "Wake word", fr: "Mot d\u2019activation" },
      description: {
        en: "Only phrases containing this word are sent (e.g. \xAB Fox, \u2026 \xBB). Empty = send everything.",
        fr: "Seules les phrases contenant ce mot sont envoy\xE9es (ex. \xAB Fox, \u2026 \xBB). Vide = tout envoyer."
      },
      default: "fox"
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
var HTML_COMMENT_SUMMARY = /<!--\s*say\s*:\s*([\s\S]*?)-->/i;
var TAG_SUMMARY = /<say>([\s\S]*?)<\/say>/i;
function extractSpokenSummary(content) {
  if (!content) return null;
  const match = HTML_COMMENT_SUMMARY.exec(content) ?? TAG_SUMMARY.exec(content);
  if (!match) return null;
  const summary = match[1].replace(/\s+/g, " ").trim();
  return summary.length > 0 ? summary : null;
}
function stripSpokenSummary(content) {
  if (!content) return "";
  return content.replace(/<!--\s*say\s*:\s*[\s\S]*?-->/gi, "").replace(/<say>[\s\S]*?<\/say>/gi, "").replace(/\n{3,}/g, "\n\n").trim();
}
var SPOKEN_SUMMARY_INSTRUCTION = "R\xE9ponds normalement en Markdown, puis termine par un commentaire HTML invisible de la forme <!-- say: ... --> contenant une \xE0 deux phrases en fran\xE7ais, sans Markdown, ni code, ni URL, qui r\xE9sument \xE0 l\u2019oral l\u2019essentiel de ta r\xE9ponse. Ce commentaire est lu \xE0 voix haute et n\u2019est pas affich\xE9.";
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

// src/index.ts
var progressQueue = [];
var replyQueue = [];
var replyCursor = 0;
var recentActions = [];
var progressCursor = 0;
var lastHealthError = null;
function currentSettings(registry) {
  try {
    return normalizeSettings(registry.context.settings("global"));
  } catch {
    return DEFAULT_SETTINGS;
  }
}
function pushProgress(text) {
  const phrase = progressPhrase(text);
  if (!phrase) return;
  progressCursor += 1;
  progressQueue.push({ id: progressCursor, text: phrase, at: Date.now() });
  while (progressQueue.length > 25) progressQueue.shift();
}
function register(registry) {
  const logger = registry.context.logger;
  const store = registry.context.storage;
  registry.registerSettings(settingsSchema);
  registry.registerAsset("assets/voice.html");
  registry.registerAsset("assets/voice.js");
  registry.registerAsset("assets/voice.css");
  registry.registerAsset("assets/control.html");
  registry.registerAsset("assets/control.js");
  registry.registerAsset("assets/control.css");
  registry.registerRpc("voice.settings", () => currentSettings(registry));
  registry.registerRpc("voice.state", async () => {
    const settings = currentSettings(registry);
    const toggles = readToggles(store);
    const health = await fetchHealth(settings.serviceUrl);
    return { ...toggles, settings, health };
  });
  registry.registerRpc("voice.setToggle", (params) => {
    const raw = String(params.target ?? "stt");
    const target = raw === "tts" || raw === "conversation" ? raw : "stt";
    const current = readToggles(store);
    const flip = params.value === "toggle";
    const requested = params.value !== false && params.value !== "false";
    const value = flip ? !toggleValue(current, target) : requested;
    const toggles = writeToggle(store, target, value);
    logger.info("Voice toggle updated", { target, value });
    return toggles;
  });
  registry.registerRpc("voice.replies", (params) => {
    const since = Number(params.since ?? 0);
    return { items: replyQueue.filter((entry) => entry.id > since), cursor: replyCursor };
  });
  registry.registerRpc("voice.recordSpoken", (params) => {
    const text = typeof params.text === "string" ? params.text.slice(0, 4e3) : "";
    if (!text) return { ok: false };
    store.set("lastSpoken.text", text);
    store.set("lastSpoken.at", Date.now());
    return { ok: true, chars: text.length };
  });
  registry.registerRpc("voice.heartbeat", () => {
    store.set("heartbeat.at", Date.now());
    store.set("heartbeat.version", registry.context.version);
    return { ok: true };
  });
  registry.registerRpc("voice.lastSpoken", () => {
    const text = store.get("lastSpoken.text");
    const at = store.get("lastSpoken.at");
    return {
      text: typeof text === "string" ? text : "",
      at: typeof at === "number" ? at : 0
    };
  });
  registry.registerRpc("voice.service", async (params) => {
    const settings = currentSettings(registry);
    if (!isLocalServiceUrl(settings.serviceUrl)) {
      return { ok: false, output: "service non local : action refus\xE9e" };
    }
    const action = String(params.action ?? "status");
    return runServiceAction(action);
  });
  registry.registerRpc("voice.status", async () => {
    const settings = currentSettings(registry);
    const health = await fetchHealth(settings.serviceUrl);
    if (!health.ok) {
      lastHealthError = health.error ?? health.lastError ?? "service indisponible";
    } else {
      lastHealthError = null;
    }
    return { ...health, serviceUrl: settings.serviceUrl };
  });
  registry.registerRpc("voice.progress", (params) => {
    const since = Number(params.since ?? 0);
    const settings = currentSettings(registry);
    if (!settings.progressNotes) return { lines: [], cursor: progressCursor };
    return {
      lines: progressQueue.filter((entry) => entry.id > since).map((entry) => entry.text),
      cursor: progressCursor
    };
  });
  registry.registerRpc("voice.preview", async (params) => {
    const settings = currentSettings(registry);
    const text = typeof params.text === "string" && params.text.trim() ? params.text : "Bonjour, la voix locale fonctionne.";
    const summary = summarizeForSpeech(text);
    return { text: summary, settings };
  });
  registry.registerRpc("voice.frame", (params, context) => {
    const settings = currentSettings(registry);
    const sessionId = typeof context?.sessionId === "string" && context.sessionId || (typeof params.sessionId === "string" ? params.sessionId : "");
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
        autoSend: settings.autoSend,
        readReplies: settings.readReplies && toggles.ttsEnabled,
        readMode: settings.readMode,
        readCode: settings.readCode,
        progressNotes: settings.progressNotes && toggles.ttsEnabled,
        hotkey: settings.hotkey,
        inputDevice: settings.inputDevice,
        sensitivity: settings.sensitivity,
        wakeWord: settings.wakeWord,
        silenceMs: settings.silenceMs,
        maxSeconds: settings.maxSeconds,
        sttEnabled: toggles.sttEnabled,
        ttsEnabled: toggles.ttsEnabled,
        conversation: toggles.conversation
      }),
      height: 40,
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
    url: `${currentSettings(registry).assetBase}/assets/control.html`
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
          en: "Install the Python service from the repository (service/install.sh) then reload this tab to check the status.",
          fr: "Installe le service Python depuis le d\xE9p\xF4t (service/install.sh) puis recharge cet onglet pour v\xE9rifier l\u2019\xE9tat."
        }
      },
      {
        type: "stack",
        direction: "row",
        gap: "sm",
        children: [
          {
            type: "button",
            label: { en: "Check status", fr: "V\xE9rifier l\u2019\xE9tat" },
            variant: "default",
            onActivate: { kind: "rpc", method: "voice.status" }
          },
          {
            type: "button",
            label: { en: "Dictation shortcut", fr: "Raccourci de dict\xE9e" },
            variant: "ghost",
            onActivate: { kind: "rpc", method: "voice.settings" }
          }
        ]
      },
      {
        type: "details",
        title: { en: "How it works", fr: "Comment \xE7a marche" },
        children: [
          {
            type: "text",
            text: {
              en: "Dictation sends microphone audio to the local service (faster-whisper). Replies are read by Kokoro, either through the spoken summary written by the model or the full rendered reply.",
              fr: "La dict\xE9e envoie l\u2019audio du micro au service local (faster-whisper). Les r\xE9ponses sont lues par Kokoro, soit via le r\xE9sum\xE9 parl\xE9 \xE9crit par le mod\xE8le, soit via la r\xE9ponse int\xE9grale rendue."
            },
            muted: true
          }
        ]
      }
    ]
  });
  registry.registerHook("tool.completed", (payload) => {
    const settings = currentSettings(registry);
    if (!settings.progressNotes || !readToggles(store).ttsEnabled) return;
    const line = buildProgressLine(payload.data);
    if (line) pushProgress(line);
    const toolName = typeof payload.data?.toolName === "string" ? payload.data.toolName : "";
    if (toolName) {
      const rawArgs = payload.data?.args ?? payload.data?.arguments ?? {};
      const past = describeToolCallPast(toolName, typeof rawArgs === "string" ? {} : rawArgs);
      if (past && !recentActions.includes(past)) {
        recentActions.push(past);
        while (recentActions.length > 4) recentActions.shift();
      }
    }
  });
  registry.registerHook("message.created", (payload) => {
    const data = payload.data ?? {};
    const segments = Array.isArray(data.segments) ? data.segments : [];
    const text = segments.filter((segment) => segment && segment.type === "text" && typeof segment.content === "string").map((segment) => String(segment.content)).join("\n").trim();
    if (!text) return;
    replyCursor += 1;
    replyQueue.push({ id: replyCursor, text, at: Date.now() });
    while (replyQueue.length > 10) replyQueue.shift();
  });
  registry.registerHook("turn.completed", () => {
    const settings = currentSettings(registry);
    if (!settings.progressNotes || !readToggles(store).ttsEnabled) return;
    if (recentActions.length > 0) {
      pushProgress(`Termin\xE9 : ${recentActions.join(", ")}`);
      recentActions.length = 0;
    } else {
      pushProgress("Termin\xE9, je te lis la r\xE9ponse");
    }
  });
  registry.registerHook("session.created", () => {
    progressQueue.length = 0;
    progressCursor = 0;
    recentActions.length = 0;
  });
  const transform = {
    id: "voice-spoken-summary",
    priority: 40,
    transform(messages, context) {
      const settings = currentSettings(registry);
      if (!settings.readReplies || settings.readMode !== "summary" || !readToggles(store).ttsEnabled) {
        return { messages };
      }
      const alreadyPresent = context.systemPrompt.includes("<!-- say:");
      if (alreadyPresent) return { messages };
      logger.debug("Injecting spoken summary instruction", { sessionId: context.sessionId });
      return {
        messages,
        systemPrompt: `${context.systemPrompt}

${SPOKEN_SUMMARY_INSTRUCTION}`
      };
    }
  };
  registry.registerMessageTransform(transform);
  void (async () => {
    const settings = currentSettings(registry);
    const health = await fetchHealth(settings.serviceUrl);
    if (!health.ok) {
      registry.context.notify({
        title: { en: "Voice service unreachable", fr: "Service vocal injoignable" },
        body: {
          en: `Start the local service (${settings.serviceUrl}) to enable dictation.`,
          fr: `D\xE9marre le service local (${settings.serviceUrl}) pour activer la dict\xE9e.`
        },
        level: "warning"
      });
      return;
    }
    logger.info("Voice service online", {
      gpu: health.gpu,
      model: health.stt?.model,
      voice: health.tts?.voice
    });
  })().catch((error) => {
    logger.warn("Voice startup check failed", { error: String(error), lastHealthError });
  });
}
function deactivate() {
  progressQueue.length = 0;
  progressCursor = 0;
}
var definition = { register, deactivate };
var index_default = definition;
export {
  deactivate,
  index_default as default,
  register
};
