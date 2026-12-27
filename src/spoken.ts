export function textFromMessageSegments(segments: unknown): string {
  if (!Array.isArray(segments)) return ''
  return segments
    .filter((segment): segment is { type: 'text'; content: string } =>
      Boolean(segment) && typeof segment === 'object' &&
      (segment as Record<string, unknown>).type === 'text' &&
      typeof (segment as Record<string, unknown>).content === 'string',
    )
    .map((segment) => segment.content.trim())
    .filter(Boolean)
    .join('\n')
    .trim()
}

const HTML_COMMENT_SUMMARY = /<!--\s*say\s*:\s*([\s\S]*?)-->/i
const TAG_SUMMARY = /<say>([\s\S]*?)<\/say>/i

export function extractSpokenSummary(content: string): string | null {
  if (!content) return null
  const match = HTML_COMMENT_SUMMARY.exec(content) ?? TAG_SUMMARY.exec(content)
  if (!match) return null
  const summary = match[1].replace(/[ \t]+/g, ' ').trim()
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

export function splitParagraphs(text: string, maxLength = 600): string[] {
  const blocks = text
    .split(/\n\s*\n/)
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const paragraphs: string[] = []
  for (const block of blocks) {
    if (block.length <= maxLength) {
      paragraphs.push(block)
      continue
    }
    let current = ''
    for (const sentence of splitSentences(block, maxLength)) {
      if (current && current.length + sentence.length + 1 > maxLength) {
        paragraphs.push(current)
        current = sentence
      } else {
        current = current ? `${current} ${sentence}` : sentence
      }
    }
    if (current) paragraphs.push(current)
  }
  return paragraphs
}

const THINK_BLOCK = /<(think|thought|redacted_thinking|reasoning)>[\s\S]*?<\/\1>/gi
const THOUGHT_SECTION = /(?:^|\n)#{0,6}\s*(pens[ée]e|thought|reasoning)\b[^\n]*\n[\s\S]*?(?=\n#{1,6}\s|$)/gi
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

export function prepareUserUtterance(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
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
  if (hour === 0 && minutes === 0) return 'minuit'
  if (hour === 12 && minutes === 0) return 'midi'
  const hourWord = hour === 0 ? 'zéro' : frenchNumber(hour, true)
  const hourUnit = hour === 1 ? 'heure' : 'heures'
  if (minutes === 0) return `${hourWord} ${hourUnit}`
  return `${hourWord} ${hourUnit} ${frenchNumber(minutes, true)}`
}

export function normalizeSpokenTimes(text: string): string {
  return text.replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_match, hours: string, minutes: string) =>
    speakClockTime(Number(hours), Number(minutes)),
  )
}

export function speechForReply(content: string, maxLines = 0): string {
  const limited = (lines: string[]): string[] => maxLines > 0 ? lines.slice(0, maxLines) : lines
  const explicit = extractSpokenSummary(content)
  if (explicit) return limited(explicit.split('\n')).join('\n').trim()
  const cleaned = stripSpokenSummary(stripThought(content)).replace(/```[\s\S]*?```/g, '')
  const lines = cleaned
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^(builder|plan|build)\b/i.test(line))
    .filter((line) => !/builder\s*[·.•-]?\s*rappel/i.test(line))
    .filter((line) => !/system\s*prompt/i.test(line))
    .filter((line) => !line.startsWith('```') && !/^\s*[-*+]\s+`/.test(line))
  return limited(lines).join('\n').trim()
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
