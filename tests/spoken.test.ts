import { describe, expect, it } from 'vitest'

import {
  extractSpokenSummary,
  normalizeSpokenTimes,
  prepareUserUtterance,
  textFromMessageSegments,
  speechForReply,
  stopSynthesis,
  splitSentences,
  stripSpokenSummary,
  summarizeForSpeech,
} from '../src/spoken.js'

describe('spoken text preparation', () => {
  it('extracts only visible text segments from a completed assistant message', () => {
    expect(textFromMessageSegments([
      { type: 'thinking', content: 'Raisonnement interne.' },
      { type: 'text', content: 'Première partie.' },
      { type: 'tool_call', toolCallId: 'tool-1' },
      { type: 'text', content: 'Deuxième partie.' },
      { type: 'text', content: 42 },
      null,
    ])).toBe('Première partie.\nDeuxième partie.')
    expect(textFromMessageSegments(undefined)).toBe('')
    expect(textFromMessageSegments([{ type: 'thinking', content: 'Interne.' }])).toBe('')
  })

  it('extracts and removes invisible summaries', () => {
    const content = 'Texte.\n<!-- say: Résumé. -->'
    expect(extractSpokenSummary(content)).toBe('Résumé.')
    expect(stripSpokenSummary(content)).toBe('Texte.')
  })

  it('splits sentences and bounds long sentences', () => {
    expect(splitSentences('Un. Deux ! Trois ?')).toEqual(['Un.', 'Deux !', 'Trois ?'])
    const parts = splitSentences(`${'mot '.repeat(80)}fin.`, 60)
    expect(parts.length).toBeGreaterThan(1)
    parts.forEach((part) => expect(part.length).toBeLessThanOrEqual(60))
    expect(splitSentences('   ')).toEqual([])
  })

  it('limits the oral summary to four lines and prefers an explicit summary', () => {
    const content = [
      'Première ligne.',
      'Deuxième ligne.',
      'Troisième ligne.',
      'Quatrième ligne.',
      'Cinquième ligne.',
    ].join('\n')
    expect(speechForReply(content).split('\n')).toHaveLength(4)
    expect(speechForReply(content)).not.toContain('Cinquième ligne.')
    expect(speechForReply('Détails techniques.\n<!-- say: Résumé court.\nDeuxième ligne. -->')).toBe('Résumé court.\nDeuxième ligne.')
  })

  it('removes thought sections and interface chrome', () => {
    const content = [
      '<think>raisonnement interne</think>',
      '## Réponse',
      'Le fichier est corrigé.',
      'Builder·rappel.',
      'system prompt injecté.',
    ].join('\n')
    const spoken = speechForReply(content)
    expect(spoken).toContain('Le fichier est corrigé.')
    expect(spoken).not.toContain('raisonnement')
    expect(spoken).not.toContain('Builder')
    expect(spoken).not.toContain('system prompt')
  })

  it('does not read Markdown code blocks in the oral summary', () => {
    const markdown = '# Titre\n\n- un\n- deux\n\n```ts\nconst secret = 1\n```\n\n[lien](https://example.com)'
    const spoken = speechForReply(markdown)
    expect(spoken).not.toContain('```')
    expect(spoken).not.toContain('const secret')
    expect(spoken.split('\n').length).toBeLessThanOrEqual(4)
  })

  it('normalizes user whitespace and spoken times', () => {
    expect(prepareUserUtterance('  bonjour   le   plugin  ')).toBe('bonjour le plugin')
    expect(normalizeSpokenTimes('Il est 22:20.')).toBe('Il est vingt-deux heures vingt.')
  })

  it('keeps summary preview as an explicit separate operation', () => {
    expect(summarizeForSpeech('Premier paragraphe.\n\nSecond paragraphe.')).toBe('Premier paragraphe.')
    expect(summarizeForSpeech('Texte\n<!-- say: Court. -->')).toBe('Court.')
  })
})

describe('stopSynthesis', () => {
  it('clears only speech state and reopens the microphone', () => {
    const playing = { speaking: true, queue: ['phrase'], micOpen: false }
    expect(stopSynthesis(playing)).toEqual({ speaking: false, queue: [], micOpen: true })
    expect(playing.queue).toHaveLength(1)
  })
})
