import { describe, expect, it } from 'vitest'

import {
  SPOKEN_SUMMARY_INSTRUCTION,
  extractSpokenSummary,
  splitSentences,
  stripSpokenSummary,
  summarizeForSpeech,
} from '../src/spoken.js'

describe('extractSpokenSummary', () => {
  it('reads the html comment form', () => {
    const content = '## Détail\n\nLong texte.\n\n<!-- say: J’ai corrigé le bug. -->'
    expect(extractSpokenSummary(content)).toBe('J’ai corrigé le bug.')
  })

  it('reads the tag form', () => {
    expect(extractSpokenSummary('Texte\n<say>Résumé court.</say>')).toBe('Résumé court.')
  })

  it('returns null when absent', () => {
    expect(extractSpokenSummary('Rien ici.')).toBeNull()
    expect(extractSpokenSummary('')).toBeNull()
  })

  it('normalizes whitespace', () => {
    expect(extractSpokenSummary('<!-- say:  un   deux \n trois -->')).toBe('un deux trois')
  })
})

describe('stripSpokenSummary', () => {
  it('removes both block forms', () => {
    const stripped = stripSpokenSummary('A\n<!-- say: b -->\n<say>c</say>\nD')
    expect(stripped).not.toContain('say')
    expect(stripped).toContain('A')
    expect(stripped).toContain('D')
  })
})

describe('splitSentences', () => {
  it('splits on sentence boundaries', () => {
    expect(splitSentences('Un. Deux ! Trois ?')).toEqual(['Un.', 'Deux !', 'Trois ?'])
  })

  it('splits very long sentences', () => {
    const long = `${'mot '.repeat(80)}fin.`
    const parts = splitSentences(long, 60)
    expect(parts.length).toBeGreaterThan(1)
    parts.forEach((part) => expect(part.length).toBeLessThanOrEqual(60))
  })

  it('returns empty for blank input', () => {
    expect(splitSentences('   ')).toEqual([])
  })
})

describe('summarizeForSpeech', () => {
  it('prefers the spoken block', () => {
    expect(summarizeForSpeech('Blabla\n<!-- say: Court. -->')).toBe('Court.')
  })

  it('falls back to the first paragraph', () => {
    const summary = summarizeForSpeech('## Titre\n\nPremier paragraphe utile.\n\nSecond.')
    expect(summary).toContain('Titre')
    expect(summary).not.toContain('#')
  })

  it('skips code blocks when falling back', () => {
    const summary = summarizeForSpeech('```js\nconst a = 1\n```\n\nVraie phrase.')
    expect(summary).toBe('Vraie phrase.')
  })
})

describe('instruction', () => {
  it('mentions the invisible comment marker', () => {
    expect(SPOKEN_SUMMARY_INSTRUCTION).toContain('<!-- say:')
  })
})
