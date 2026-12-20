import { describe, expect, it } from 'vitest'

import {
  extractSpokenSummary,
  normalizeSpokenTimes,
  prepareUserUtterance,
  speechForReply,
  stopSynthesis,
  splitSentences,
  stripSpokenSummary,
  summarizeForSpeech,
} from '../src/spoken.js'

describe('spoken text preparation', () => {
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

  it('reads the complete answer instead of only its tail', () => {
    const content = [
      'Première ligne.',
      'Deuxième ligne.',
      'Troisième ligne.',
      'Quatrième ligne.',
      'Cinquième ligne.',
    ].join('\n')
    const spoken = speechForReply(content)
    expect(spoken).toContain('Première ligne.')
    expect(spoken).toContain('Cinquième ligne.')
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

  it('preserves Markdown structure and code for the service renderer', () => {
    const markdown = '# Titre\n\n- un\n- deux\n\n```ts\nconst secret = 1\n```\n\n[lien](https://example.com)'
    const spoken = speechForReply(markdown)
    expect(spoken).toContain('# Titre')
    expect(spoken).toContain('- un')
    expect(spoken).toContain('```ts\nconst secret = 1\n```')
    expect(spoken).toContain('[lien](https://example.com)')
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
