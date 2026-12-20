const HTML_COMMENT_SUMMARY = /<!--\s*say\s*:\s*([\s\S]*?)-->/i
const TAG_SUMMARY = /<say>([\s\S]*?)<\/say>/i

export function extractSpokenSummary(content: string): string | null {
  if (!content) return null
  const match = HTML_COMMENT_SUMMARY.exec(content) ?? TAG_SUMMARY.exec(content)
  if (!match) return null
  const summary = match[1].replace(/\s+/g, ' ').trim()
  return summary.length > 0 ? summary : null
}

export function stripSpokenSummary(content: string): string {
  if (!content) return ''
  return content
    .replace(/<!--\s*say\s*:\s*[\s\S]*?-->/gi, '')
    .replace(/<say>[\s\S]*?<\/say>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const SPOKEN_SUMMARY_INSTRUCTION =
  'Réponds normalement en Markdown, puis termine par un commentaire HTML invisible de la forme ' +
  '<!-- say: ... --> contenant une à deux phrases en français, sans Markdown, ni code, ni URL, ' +
  'qui résument à l’oral l’essentiel de ta réponse. Ce commentaire est lu à voix haute et n’est pas affiché.'

export function splitSentences(text: string, maxLength = 220): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return []
  const raw = normalized.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) ?? [normalized]
  const sentences: string[] = []
  for (const part of raw) {
    const sentence = part.trim()
    if (!sentence) continue
    if (sentence.length <= maxLength) {
      sentences.push(sentence)
      continue
    }
    let buffer = ''
    for (const word of sentence.split(' ')) {
      if (buffer.length + word.length + 1 > maxLength && buffer) {
        sentences.push(buffer.trim())
        buffer = word
      } else {
        buffer = buffer ? `${buffer} ${word}` : word
      }
    }
    if (buffer.trim()) sentences.push(buffer.trim())
  }
  return sentences
}

const THINK_BLOCK = /<(think|thought|redacted_thinking|reasoning)>[\s\S]*?<\/\1>/gi
const THOUGHT_SECTION =
  /(?:^|\n)#{0,6}\s*(pens[ée]e|thought|reasoning)\b[^\n]*\n[\s\S]*?(?=\n#{1,6}\s|$)/gi
const FINAL_HEADING = /(?:^|\n)#{1,6}\s*(réponse finale|réponse|answer|final)\b/i

export function stripThought(content: string): string {
  if (!content) return ''
  let text = content.replace(THINK_BLOCK, '')
  const finalAt = text.search(FINAL_HEADING)
  if (finalAt >= 0) {
    text = text.slice(finalAt).replace(/^\n?#{1,6}\s*(réponse finale|réponse|answer|final)\b[^\n]*/i, '')
  } else {
    text = text.replace(THOUGHT_SECTION, '\n')
  }
  return text
}

export function stripCodeBlocks(content: string): string {
  if (!content) return ''
  return content.replace(/```[\s\S]*?```/g, '').replace(/^(?: {4}|\t).+$/gm, '')
}

export function echoTranscript(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function prepareUserUtterance(text: string): string {
  return echoTranscript(text)
}

export function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface SpeechPlayback {
  speaking: boolean
  queue: string[]
  micOpen: boolean
}

export function stopSynthesis(playback: SpeechPlayback): SpeechPlayback {
  return { speaking: false, queue: [], micOpen: true }
}

export function isEchoOfSpoken(heard: string, spoken: string): boolean {
  const left = normalizeForMatch(heard)
  const right = normalizeForMatch(spoken)
  if (!left || !right) return false
  if (left === right) return true
  if (left.length <= 32 && right.includes(left)) return true
  return false
}

export function gateUtterance(text: string, wakeWordEnabled: boolean, wakeWord = 'fox'): string | null {
  const phrase = prepareUserUtterance(text)
  if (!phrase) return null
  if (!wakeWordEnabled) return phrase
  const word = prepareUserUtterance(wakeWord).toLowerCase()
  if (!word) return phrase
  const normalized = phrase
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
  const needle = word.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return normalized.includes(needle) ? phrase : null
}

const BULLET = /^([-*•]|\d+[.)])\s+/

function frenchNumber(value: number, feminine: boolean): string {
  const units = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize']
  if (value === 1) return feminine ? 'une' : 'un'
  if (value < 17) return units[value] ?? String(value)
  if (value < 20) return `dix-${units[value - 10]}`
  if (value < 60) {
    const tens = ['vingt', 'trente', 'quarante', 'cinquante'][Math.floor(value / 10) - 2]
    const rest = value % 10
    if (rest === 0) return tens
    if (rest === 1) return `${tens}-et-${feminine ? 'une' : 'un'}`
    return `${tens}-${frenchNumber(rest, feminine)}`
  }
  return String(value)
}

export function speakClockTime(hours: number, minutes: number): string {
  const hour = ((hours % 24) + 24) % 24
  const minute = minutes
  if (hour === 0 && minute === 0) return 'minuit'
  if (hour === 12 && minute === 0) return 'midi'
  const hourWord = hour === 0 ? 'zéro' : frenchNumber(hour, true)
  const hourUnit = hour === 1 ? 'heure' : 'heures'
  if (minute === 0) return `${hourWord} ${hourUnit}`
  return `${hourWord} ${hourUnit} ${frenchNumber(minute, true)}`
}

export function normalizeSpokenTimes(text: string): string {
  return text.replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_match, hours: string, minutes: string) =>
    speakClockTime(Number(hours), Number(minutes)),
  )
}

const CUTOFF_PHRASE = /^(merci|merci beaucoup|de rien|thank you|thanks)$/

export function isCutoffPhrase(text: string): boolean {
  const phrase = normalizeForMatch(text).replace(/[.!?]+$/g, '').trim()
  return CUTOFF_PHRASE.test(phrase)
}

export function speechForMicClose(_text: string): string {
  return ''
}

function isBullet(line: string): boolean {
  return BULLET.test(line)
}

function selectSpokenLines(lines: string[], tailLines: number): string[] {
  if (lines.length <= tailLines) return lines
  const tail = lines.slice(-tailLines)
  const cut = lines.length - tail.length
  if (cut > 0 && isBullet(tail[0] ?? '') && !isBullet(lines[cut - 1] ?? '')) {
    return [lines[cut - 1], ...tail]
  }
  return tail
}

export function speechForReply(content: string, tailLines = 4): string {
  const cleaned = stripSpokenSummary(stripCodeBlocks(stripThought(content)))
  const lines = cleaned
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('```') && !/^<(think|thought|reasoning)\b/i.test(line))
    .filter((line) => !/^(builder|plan|build)\b/i.test(line))
    .filter((line) => !/builder\s*[·.•-]?\s*rappel/i.test(line))
    .filter((line) => !/system\s*prompt/i.test(line))
    .filter((line) => !/terminé,\s*je te lis la réponse/i.test(line))
  const count = Number.isFinite(tailLines) ? Math.max(1, Math.trunc(tailLines)) : 4
  const tail = selectSpokenLines(lines, count).map((line) => line.replace(BULLET, ''))
  return normalizeSpokenTimes(
    tail
      .join(' ')
      .replace(/[#>*_`|]/g, '')
      .replace(/system\s*prompt\s*[·.•-]?\s*injecté\.?/gi, '')
      .replace(/terminé,\s*je te lis la réponse\.?/gi, '')
      .replace(/\s+/g, ' ')
      .trim(),
  )
}

export function summarizeForSpeech(content: string, maxLength = 320): string {
  const summary = extractSpokenSummary(content)
  if (summary) return summary
  const withoutSummary = stripSpokenSummary(content)
  const paragraphs = withoutSummary
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0 && !block.startsWith('```'))
  const first = paragraphs[0] ?? ''
  const flat = first.replace(/[#>*_`|-]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!flat) return ''
  return flat.length > maxLength ? `${flat.slice(0, maxLength).trim()}…` : flat
}

export function isCompletionMessage(content: string): boolean {
  return extractSpokenSummary(content) !== null
}
