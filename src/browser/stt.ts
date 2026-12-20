export function sttRequestUrl(serviceUrl: string, language: string): string {
  const normalized = language.trim().toLowerCase()
  const requested = normalized === 'auto' ? '' : normalized
  return `${serviceUrl.replace(/\/+$/, '')}/stt?language=${encodeURIComponent(requested)}`
}
