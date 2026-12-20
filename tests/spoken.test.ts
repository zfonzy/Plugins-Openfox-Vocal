import { describe, expect, it } from 'vitest'

import {
  SPOKEN_SUMMARY_INSTRUCTION,
  echoTranscript,
  extractSpokenSummary,
  gateUtterance,
  isEchoOfSpoken,
  isCutoffPhrase,
  normalizeSpokenTimes,
  speechForMicClose,
  speechForReply,
  stopSynthesis,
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

describe('speechForReply', () => {
  it('keeps only the last prose lines', () => {
    const content = ['Première ligne.', 'Deuxième ligne.', 'Troisième ligne.', 'Quatrième ligne.', 'Cinquième ligne.'].join('\n')
    expect(speechForReply(content, 2)).toBe('Quatrième ligne. Cinquième ligne.')
  })

  it('drops code blocks and the thought section', () => {
    const content = [
      '<think>je réfléchis au correctif</think>',
      '## Pensée',
      'Détail interne qui ne doit pas être lu.',
      '## Réponse',
      'Le fichier est corrigé.',
      '```ts',
      'const secret = 1',
      '```',
      'Tu peux relancer le test.',
    ].join('\n')
    const spoken = speechForReply(content, 4)
    expect(spoken).toContain('Le fichier est corrigé.')
    expect(spoken).toContain('Tu peux relancer le test.')
    expect(spoken).not.toContain('secret')
    expect(spoken).not.toContain('réfléchis')
    expect(spoken).not.toContain('interne')
  })

  it('speaks the same text that is displayed', () => {
    expect(echoTranscript('  bonjour   le   plugin  ')).toBe('bonjour le plugin')
  })
})

describe('stopSynthesis', () => {
  it('cuts playback at once and reopens the microphone', () => {
    const playing = { speaking: true, queue: ['phrase en cours', 'suite de la réponse'], micOpen: false }
    const stopped = stopSynthesis(playing)
    expect(stopped.speaking).toBe(false)
    expect(stopped.queue).toEqual([])
    expect(stopped.micOpen).toBe(true)
    expect(playing.queue).toHaveLength(2)
  })
})

describe('isEchoOfSpoken', () => {
  it('treats the spoken reply as an echo', () => {
    expect(isEchoOfSpoken('Merci', 'Merci.')).toBe(true)
    expect(isEchoOfSpoken('builder rappel', 'Builder·rappel.')).toBe(true)
  })

  it('keeps a new user phrase', () => {
    expect(isEchoOfSpoken('allume la lumière', 'Merci.')).toBe(false)
    expect(isEchoOfSpoken('merci encore', 'Merci.')).toBe(false)
  })
})

describe('normalizeSpokenTimes', () => {
  it('reads 24h times in French', () => {
    expect(normalizeSpokenTimes('Il est 22:20.')).toBe('Il est vingt-deux heures vingt.')
    expect(normalizeSpokenTimes('9:05')).toBe('neuf heures cinq')
    expect(normalizeSpokenTimes('14:00')).toBe('quatorze heures')
  })
})

describe('speechForReply visible answer', () => {
  it('reads the displayed reply instead of a cut-off list', () => {
    const raw = [
      'Je ne suis pas sûr de ce que tu vises — précise :',
      '',
      "- l'**heure** (22:20) ?",
      '- mon **arrêt** sur le plugin vocal ?',
      '- autre chose dans mes dernières réponses ?',
      '',
      'Dis-moi laquelle et je détaille.',
      '',
      "<!-- say: Je ne suis pas sûr de ce que tu veux dire. -->",
    ].join('\n')
    const spoken = speechForReply(raw, 4)
    expect(spoken).toContain('Je ne suis pas sûr de ce que tu vises')
    expect(spoken).toContain("l'heure (vingt-deux heures vingt)")
    expect(spoken).not.toContain('22:20')
    expect(spoken).not.toContain('**')
    expect(spoken).not.toContain('say:')
  })
})

describe('speechForMicClose', () => {
  it('does not synthesize merci when the microphone is cut', () => {
    expect(speechForMicClose('Merci.')).toBe('')
    expect(speechForMicClose('merci')).toBe('')
    expect(isCutoffPhrase('Merci.')).toBe(true)
    expect(isCutoffPhrase('De rien.')).toBe(true)
    expect(isCutoffPhrase('il est vingt-deux heures vingt')).toBe(false)
  })
})

describe('speechForReply chrome', () => {
  it('drops the builder reminder', () => {
    expect(speechForReply('Merci.\nBuilder·rappel.', 4)).toBe('Merci.')
  })
})

describe('gateUtterance', () => {
  it('sends any finished phrase when the fox filter is off', () => {
    expect(gateUtterance('allume la lumière', false)).toBe('allume la lumière')
  })

  it('drops a phrase without fox when the filter is on', () => {
    expect(gateUtterance('allume la lumière', true)).toBeNull()
  })

  it('keeps a phrase that contains fox when the filter is on', () => {
    expect(gateUtterance('fox allume la lumière', true, 'fox')).toBe('fox allume la lumière')
  })
})

describe('instruction', () => {
  it('mentions the invisible comment marker', () => {
    expect(SPOKEN_SUMMARY_INSTRUCTION).toContain('<!-- say:')
  })
})
