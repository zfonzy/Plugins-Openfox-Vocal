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
