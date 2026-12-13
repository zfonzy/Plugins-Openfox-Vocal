import { describe, expect, it } from 'vitest'

import { buildProgressLine, describeToolCall, describeToolCallPast, progressPhrase } from '../src/progress.js'

describe('describeToolCall', () => {
  it('names the edited file', () => {
    expect(describeToolCall('edit_file', { path: 'src/app/main.ts' })).toBe('je modifie main.ts')
    expect(describeToolCall('read_file', { path: '/tmp/x.py' })).toBe('je lis x.py')
    expect(describeToolCall('write_file', { path: 'README.md' })).toBe("j'écris README.md")
  })

  it('summarizes commands', () => {
    expect(describeToolCall('run_command', { command: 'npm run build --silent' })).toBe(
      'je lance une commande : npm run build',
    )
  })

  it('falls back for unknown tools', () => {
    expect(describeToolCall('my_custom_tool')).toBe('j’utilise my custom tool')
  })
})

describe('buildProgressLine', () => {
  it('extracts from hook payload data', () => {
    expect(buildProgressLine({ toolName: 'read_file', args: { path: 'a/b/c.ts' } })).toBe('je lis c.ts')
  })

  it('accepts stringified arguments', () => {
    expect(buildProgressLine({ name: 'edit_file', arguments: '{"path":"x/y.ts"}' })).toBe('je modifie y.ts')
  })

  it('returns null without tool name', () => {
    expect(buildProgressLine({})).toBeNull()
    expect(buildProgressLine(undefined)).toBeNull()
  })
})

describe('describeToolCallPast', () => {
  it('describes completed actions in the past tense', () => {
    expect(describeToolCallPast('edit_file', { path: 'src/app.ts' })).toBe('j’ai modifié app.ts')
    expect(describeToolCallPast('run_command', { command: 'npm test' })).toBe('j’ai lancé une commande')
    expect(describeToolCallPast('unknown_tool')).toBe('')
  })
})

describe('progressPhrase', () => {
  it('adds a trailing period once', () => {
    expect(progressPhrase('je lis a.ts')).toBe('je lis a.ts.')
    expect(progressPhrase('terminé.')).toBe('terminé.')
  })
})
