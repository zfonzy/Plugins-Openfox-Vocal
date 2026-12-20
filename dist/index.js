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
function canSpeakProgress(pluginEnabled, progressNotes, ttsEnabled) {
  return pluginEnabled && progressNotes && ttsEnabled;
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
  conversation: true,
  pluginEnabled: true
};
var STT_KEY = "toggles.sttEnabled";
var TTS_KEY = "toggles.ttsEnabled";
var CONVERSATION_KEY = "toggles.conversation";
var PLUGIN_KEY = "toggles.pluginEnabled";
function readToggles(store) {
  const stt = store.get(STT_KEY);
  const tts = store.get(TTS_KEY);
  const conversation = store.get(CONVERSATION_KEY);
  const plugin = store.get(PLUGIN_KEY);
  return {
    sttEnabled: stt === void 0 || stt === null ? DEFAULT_TOGGLES.sttEnabled : stt === true || stt === "true",
    ttsEnabled: tts === void 0 || tts === null ? DEFAULT_TOGGLES.ttsEnabled : tts === true || tts === "true",
    conversation: true,
    pluginEnabled: plugin === void 0 || plugin === null ? DEFAULT_TOGGLES.pluginEnabled : plugin === true || plugin === "true"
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
    silence: String(options.silenceMs),
    maxseconds: String(options.maxSeconds),
    stt: options.sttEnabled === false ? "0" : "1",
    tts: options.ttsEnabled === false ? "0" : "1",
    conv: options.conversation ? "1" : "0",
    plugin: options.pluginEnabled === false ? "0" : "1",
    echo: options.echoTranscript === false ? "0" : "1",
    tail: String(options.replyTailLines ?? 4),
    fox: options.wakeWordEnabled ? "1" : "0"
  });
  const base = options.assetBase.replace(/\/+$/, "");
  return `${base}/assets/voice.html?${params.toString()}`;
}
function standbyTurn() {
  return { phase: "standby", micOpen: true, synthesisAllowed: true };
}
function advanceTurn(turn, event) {
  if (event === "stop" || event === "speak-end" || event === "error") return standbyTurn();
  if (event === "capture") return { phase: "processing", micOpen: false, synthesisAllowed: true };
  if (event === "reply") return { phase: "reply", micOpen: false, synthesisAllowed: true };
  if (event === "speak") return { phase: "speaking", micOpen: false, synthesisAllowed: true };
  return turn;
}

// src/settings.ts
var DEFAULT_SETTINGS = {
  serviceUrl: "http://127.0.0.1:8791",
  assetBase: "/api/plugins/openfox-voice/assets",
  language: "fr",
  voice: "piper-siwis",
  speed: 1,
  autoSend: true,
  readReplies: true,
  readMode: "full",
  readCode: false,
  progressNotes: true,
  hotkey: "ctrl+shift+space",
  inputDevice: "",
  sensitivity: 1,
  silenceMs: 700,
  maxSeconds: 30,
  echoTranscript: true,
  replyTailLines: 4,
  wakeWord: "fox",
  wakeWordEnabled: false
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
    voice: typeof values.voice === "string" && values.voice.trim() ? values.voice.trim() : "piper-siwis",
    speed: clamp(Number(values.speed ?? DEFAULT_SETTINGS.speed), 0.5, 2),
    autoSend: values.autoSend === void 0 ? DEFAULT_SETTINGS.autoSend : values.autoSend === true || values.autoSend === "true",
    readReplies: values.readReplies === void 0 ? true : values.readReplies === true || values.readReplies === "true",
    readMode,
    readCode: values.readCode === true || values.readCode === "true",
    progressNotes: values.progressNotes === void 0 ? true : values.progressNotes === true || values.progressNotes === "true",
    hotkey: typeof values.hotkey === "string" && values.hotkey.trim() ? values.hotkey.trim() : DEFAULT_SETTINGS.hotkey,
    inputDevice: typeof values.inputDevice === "string" ? values.inputDevice.trim() : "",
    sensitivity: clamp(Number(values.sensitivity ?? DEFAULT_SETTINGS.sensitivity), 0.5, 3),
    silenceMs: clamp(Number(values.silenceMs ?? DEFAULT_SETTINGS.silenceMs), 300, 3e3),
    maxSeconds: clamp(Number(values.maxSeconds ?? DEFAULT_SETTINGS.maxSeconds), 5, 300),
    echoTranscript: values.echoTranscript === void 0 ? true : values.echoTranscript === true || values.echoTranscript === "true",
    replyTailLines: clamp(Number(values.replyTailLines ?? DEFAULT_SETTINGS.replyTailLines), 1, 12),
    wakeWord: typeof values.wakeWord === "string" && values.wakeWord.trim() ? values.wakeWord.trim() : DEFAULT_SETTINGS.wakeWord,
    wakeWordEnabled: values.wakeWordEnabled === true || values.wakeWordEnabled === "true"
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
      description: {
        en: "Piper Siwis, Pocket Estelle, or Canora Louis.",
        fr: "Piper Siwis, Pocket Estelle ou Canora Louis."
      },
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
    },
    {
      key: "echoTranscript",
      type: "boolean",
      label: { en: "Speak the displayed phrase", fr: "Dire la phrase affich\xE9e" },
      description: {
        en: "The recognized sentence is shown and spoken, then sent to the model.",
        fr: "La phrase reconnue est affich\xE9e et dite, puis envoy\xE9e au mod\xE8le."
      },
      default: true
    },
    {
      key: "wakeWordEnabled",
      type: "boolean",
      label: { en: "Fox filter", fr: "Filtre \xAB fox \xBB" },
      description: {
        en: "Off: every finished phrase is sent. On: only a phrase containing \xAB fox \xBB is kept.",
        fr: "D\xE9sactiv\xE9 : toute phrase termin\xE9e est envoy\xE9e. Activ\xE9 : seule une phrase contenant \xAB fox \xBB est retenue."
      },
      default: false
    },
    {
      key: "wakeWord",
      type: "text",
      label: { en: "Wake word", fr: "Mot d\u2019activation" },
      description: {
        en: "Used only when the fox filter is on.",
        fr: "Utilis\xE9 seulement quand le filtre fox est activ\xE9."
      },
      default: DEFAULT_SETTINGS.wakeWord
    },
    {
      key: "replyTailLines",
      type: "number",
      label: { en: "Last lines read aloud", fr: "Derni\xE8res lignes lues" },
      description: {
        en: "Only these last prose lines of the reply are spoken. Code blocks and the thought section are skipped.",
        fr: "Seules ces derni\xE8res lignes de prose sont lues. Les blocs de code et la section pens\xE9e sont exclus."
      },
      default: DEFAULT_SETTINGS.replyTailLines
    }
  ]
};

// src/index.ts
import { readFile, writeFile } from "fs/promises";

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
function stripCodeBlocks(content) {
  if (!content) return "";
  return content.replace(/```[\s\S]*?```/g, "").replace(/^(?: {4}|\t).+$/gm, "");
}
function echoTranscript(text) {
  return text.replace(/\s+/g, " ").trim();
}
function prepareUserUtterance(text) {
  return echoTranscript(text);
}
function normalizeForMatch(text) {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function isEchoOfSpoken(heard, spoken) {
  const left = normalizeForMatch(heard);
  const right = normalizeForMatch(spoken);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length <= 32 && right.includes(left)) return true;
  return false;
}
function gateUtterance(text, wakeWordEnabled, wakeWord = "fox") {
  const phrase = prepareUserUtterance(text);
  if (!phrase) return null;
  if (!wakeWordEnabled) return phrase;
  const word = prepareUserUtterance(wakeWord).toLowerCase();
  if (!word) return phrase;
  const normalized = phrase.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const needle = word.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return normalized.includes(needle) ? phrase : null;
}
var BULLET = /^([-*•]|\d+[.)])\s+/;
function frenchNumber(value, feminine) {
  const units = ["z\xE9ro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize"];
  if (value === 1) return feminine ? "une" : "un";
  if (value < 17) return units[value] ?? String(value);
  if (value < 20) return `dix-${units[value - 10]}`;
  if (value < 60) {
    const tens = ["vingt", "trente", "quarante", "cinquante"][Math.floor(value / 10) - 2];
    const rest = value % 10;
    if (rest === 0) return tens;
    if (rest === 1) return `${tens}-et-${feminine ? "une" : "un"}`;
    return `${tens}-${frenchNumber(rest, feminine)}`;
  }
  return String(value);
}
function speakClockTime(hours, minutes) {
  const hour = (hours % 24 + 24) % 24;
  const minute = minutes;
  if (hour === 0 && minute === 0) return "minuit";
  if (hour === 12 && minute === 0) return "midi";
  const hourWord = hour === 0 ? "z\xE9ro" : frenchNumber(hour, true);
  const hourUnit = hour === 1 ? "heure" : "heures";
  if (minute === 0) return `${hourWord} ${hourUnit}`;
  return `${hourWord} ${hourUnit} ${frenchNumber(minute, true)}`;
}
function normalizeSpokenTimes(text) {
  return text.replace(
    /\b([01]?\d|2[0-3]):([0-5]\d)\b/g,
    (_match, hours, minutes) => speakClockTime(Number(hours), Number(minutes))
  );
}
function isBullet(line) {
  return BULLET.test(line);
}
function selectSpokenLines(lines, tailLines) {
  if (lines.length <= tailLines) return lines;
  const tail = lines.slice(-tailLines);
  const cut = lines.length - tail.length;
  if (cut > 0 && isBullet(tail[0] ?? "") && !isBullet(lines[cut - 1] ?? "")) {
    return [lines[cut - 1], ...tail];
  }
  return tail;
}
function speechForReply(content, tailLines = 4) {
  const cleaned = stripSpokenSummary(stripCodeBlocks(stripThought(content)));
  const lines = cleaned.split("\n").map((line) => line.trim()).filter((line) => line.length > 0 && !line.startsWith("```") && !/^<(think|thought|reasoning)\b/i.test(line)).filter((line) => !/^(builder|plan|build)\b/i.test(line)).filter((line) => !/builder\s*[·.•-]?\s*rappel/i.test(line)).filter((line) => !/system\s*prompt/i.test(line)).filter((line) => !/terminé,\s*je te lis la réponse/i.test(line));
  const count = Number.isFinite(tailLines) ? Math.max(1, Math.trunc(tailLines)) : 4;
  const tail = selectSpokenLines(lines, count).map((line) => line.replace(BULLET, ""));
  return normalizeSpokenTimes(
    tail.join(" ").replace(/[#>*_`|]/g, "").replace(/system\s*prompt\s*[·.•-]?\s*injecté\.?/gi, "").replace(/terminé,\s*je te lis la réponse\.?/gi, "").replace(/\s+/g, " ").trim()
  );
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
    return { ...DEFAULT_SETTINGS };
  }
}
function applyWakeOverride(settings, stored) {
  if (stored === true || stored === "true") return { ...settings, wakeWordEnabled: true };
  if (stored === false || stored === "false") return { ...settings, wakeWordEnabled: false };
  return settings;
}
function pushProgress(text) {
  const phrase = progressPhrase(text);
  if (!phrase || /terminé,\s*je te lis la réponse/i.test(phrase) || /system\s*prompt/i.test(phrase)) return;
  progressCursor += 1;
  progressQueue.push({ id: progressCursor, text: phrase, at: Date.now() });
  while (progressQueue.length > 25) progressQueue.shift();
}
function register(registry) {
  const logger = registry.context.logger;
  const store = registry.context.storage;
  let turn = standbyTurn();
  const effectiveSettings = () => applyWakeOverride(currentSettings(registry), store.get("wakeWordEnabled"));
  registry.registerSettings(settingsSchema);
  registry.registerAsset("assets/voice.html");
  registry.registerAsset("assets/voice.js");
  registry.registerAsset("assets/voice.css");
  registry.registerAsset("assets/control.html");
  registry.registerAsset("assets/control.js");
  registry.registerAsset("assets/control.css");
  registry.registerRpc("voice.settings", () => effectiveSettings());
  registry.registerRpc("voice.state", async () => {
    const settings = effectiveSettings();
    const toggles = readToggles(store);
    const health = await fetchHealth(settings.serviceUrl);
    return { ...toggles, settings, health };
  });
  registry.registerRpc("voice.setToggle", (params) => {
    const raw = String(params.target ?? "stt");
    const target = raw === "tts" || raw === "conversation" || raw === "plugin" ? raw : "stt";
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
    const pluginOn = readToggles(store).pluginEnabled;
    return {
      items: pluginOn ? replyQueue.filter((entry) => entry.id > since) : [],
      cursor: replyCursor
    };
  });
  registry.registerRpc("voice.prepareSpeech", (params) => {
    const settings = currentSettings(registry);
    const raw = typeof params.text === "string" ? params.text : "";
    const text = speechForReply(raw, settings.replyTailLines);
    return { text };
  });
  registry.registerRpc("voice.echo", (params) => {
    const settings = currentSettings(registry);
    const text = prepareUserUtterance(typeof params.text === "string" ? params.text : "");
    if (!text || !settings.echoTranscript || !readToggles(store).pluginEnabled) return { text: "", speak: false };
    return { text, speak: true };
  });
  registry.registerRpc("voice.setWakeFilter", async (params) => {
    const enabled = params.value === true || params.value === "true" || params.value === "1";
    store.set("wakeWordEnabled", enabled);
    const voiceConfigPath = new URL("../config/voice.json", import.meta.url);
    const raw = JSON.parse(await readFile(voiceConfigPath, "utf8"));
    raw.wakeWord = "fox";
    raw.wakeWordEnabled = enabled;
    await writeFile(voiceConfigPath, `${JSON.stringify(raw, null, 2)}
`);
    await fetch("http://127.0.0.1:10369/api/plugins/openfox-voice/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ values: { wakeWordEnabled: enabled, wakeWord: "fox" } })
    }).catch(() => void 0);
    logger.info("Wake filter updated", { enabled });
    return { wakeWordEnabled: enabled, wakeWord: "fox" };
  });
  registry.registerRpc("voice.turn", (params) => {
    const event = String(params.event ?? "");
    if (event === "capture" || event === "reply" || event === "speak" || event === "speak-end" || event === "stop" || event === "error") {
      turn = advanceTurn(turn, event);
    }
    return turn;
  });
  registry.registerRpc("voice.submit", async (params, context) => {
    const settings = effectiveSettings();
    const phrase = gateUtterance(
      typeof params.text === "string" ? params.text : "",
      settings.wakeWordEnabled,
      settings.wakeWord
    );
    const sessionId = typeof params.sessionId === "string" && params.sessionId || (typeof context?.sessionId === "string" ? context.sessionId : "");
    if (!phrase) return { ok: false, error: settings.wakeWordEnabled ? "filtre" : "vide" };
    const spokenText = store.get("lastSpoken.text");
    const spokenAt = store.get("lastSpoken.at");
    if (typeof spokenText === "string" && typeof spokenAt === "number" && Date.now() - spokenAt < 15e3 && isEchoOfSpoken(phrase, spokenText)) {
      logger.info("Voice transcript dropped as echo", { chars: phrase.length });
      return { ok: false, error: "echo", text: phrase };
    }
    const sentText = store.get("lastSubmit.text");
    const sentAt = store.get("lastSubmit.at");
    if (typeof sentText === "string" && typeof sentAt === "number" && Date.now() - sentAt < 8e3 && isEchoOfSpoken(phrase, sentText)) {
      logger.info("Voice transcript dropped as duplicate", { chars: phrase.length });
      return { ok: false, error: "doublon", text: phrase };
    }
    if (!readToggles(store).pluginEnabled) return { ok: false, error: "arr\xEAt\xE9" };
    if (!sessionId) return { ok: false, error: "session" };
    turn = advanceTurn(turn, "capture");
    store.set("lastSubmit.text", phrase);
    store.set("lastSubmit.at", Date.now());
    try {
      const response = await fetch(`http://127.0.0.1:10369/api/sessions/${encodeURIComponent(sessionId)}/message`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: phrase })
      });
      if (!response.ok) {
        turn = advanceTurn(turn, "error");
        logger.info("Voice transcript rejected", { sessionId, chars: phrase.length, status: response.status });
        return { ok: false, status: response.status, text: phrase };
      }
      logger.info("Voice transcript sent", { sessionId, chars: phrase.length, status: response.status });
      return { ok: true, status: response.status, text: phrase };
    } catch (error) {
      turn = advanceTurn(turn, "error");
      logger.warn("Voice transcript failed", { sessionId, error: String(error) });
      return { ok: false, error: "echec", text: phrase };
    }
  });
  registry.registerRpc("voice.plugin", async (params) => {
    const settings = currentSettings(registry);
    const action = String(params.action ?? "status");
    let service = { ok: true, output: "" };
    if (action === "stop") {
      setPluginRunning(store, false);
      if (isLocalServiceUrl(settings.serviceUrl)) service = await runServiceAction("stop");
    } else if (action === "start") {
      setPluginRunning(store, true);
      if (isLocalServiceUrl(settings.serviceUrl)) service = await runServiceAction("start");
    } else if (action === "restart") {
      setPluginRunning(store, true);
      if (isLocalServiceUrl(settings.serviceUrl)) service = await runServiceAction("restart");
    }
    logger.info("Voice plugin power", { action, serviceOk: service.ok });
    return { action, ok: service.ok, output: service.output, ...readToggles(store) };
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
    const settings = effectiveSettings();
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
        silenceMs: settings.silenceMs,
        maxSeconds: settings.maxSeconds,
        sttEnabled: toggles.pluginEnabled && toggles.sttEnabled,
        ttsEnabled: toggles.pluginEnabled && toggles.ttsEnabled,
        conversation: toggles.pluginEnabled && toggles.conversation,
        pluginEnabled: toggles.pluginEnabled,
        echoTranscript: settings.echoTranscript,
        replyTailLines: settings.replyTailLines,
        wakeWordEnabled: settings.wakeWordEnabled
      }),
      height: 68,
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
              fr: "Bouton reconnaissance : la veille capte la phrase, l\u2019affiche, la dit, puis l\u2019envoie au mod\xE8le. Bouton synth\xE8se : seules les derni\xE8res lignes de la r\xE9ponse finale sont lues, sans code ni section pens\xE9e. Bouton arr\xEAt : coupe le plugin, un second clic le relance."
            },
            muted: true
          }
        ]
      }
    ]
  });
  registry.registerHook("tool.completed", (payload) => {
    const settings = currentSettings(registry);
    const toggles = readToggles(store);
    if (!canSpeakProgress(toggles.pluginEnabled, settings.progressNotes, toggles.ttsEnabled)) return;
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
    const role = typeof data.role === "string" ? data.role : "";
    if (role && role !== "assistant") return;
    if (!text || !readToggles(store).pluginEnabled) return;
    const spoken = speechForReply(text, currentSettings(registry).replyTailLines);
    if (!spoken) return;
    replyCursor += 1;
    replyQueue.push({ id: replyCursor, text, spoken, at: Date.now() });
    while (replyQueue.length > 10) replyQueue.shift();
  });
  registry.registerHook("turn.completed", () => {
    recentActions.length = 0;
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
      const toggles = readToggles(store);
      if (!toggles.pluginEnabled || !settings.readReplies || settings.readMode !== "summary" || !toggles.ttsEnabled) {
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
