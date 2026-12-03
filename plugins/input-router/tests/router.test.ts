import { expect, test } from 'claude-code/testing'

const BIG = Array.from({ length: 1500 }, (_, i) => `line ${i}: const value${i} = compute(${i})`).join('\n')
const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

const readRecord = (content: string) => ({
  type: 'text' as const,
  file: { filePath: '/a.ts', content, numLines: content.split('\n').length, startLine: 1, totalLines: 1500 },
})

test('a large Read is condensed by Haiku', async ($, on) => {
  let asked = ''
  on('model.complete', (_, e) => {
    asked = e.prompt
    return { value: { isAnswered: true, text: '## Relevant excerpts\nL3-L3: line 2\n## Summary\n- stuff', usage: USAGE } }
  })
  on('tool.call', () => ({ result: readRecord(BIG) }))

  const r = await $.tool.call({ tool: 'Read', file_path: '/a.ts' })
  const content = (r.result as { file: { content: string } }).file.content
  expect(content).toContain('[input-router]')
  expect(content).toContain('## Relevant excerpts')
  expect(content.length).toBeLessThan(1000)
  expect(asked).toContain('<tool_output')
})

test('small reads, targeted reads and failures pass through raw', async ($, on) => {
  on('model.complete', () => ({ value: { isAnswered: false, reason: 'aborted', usage: USAGE } }))
  on('tool.call', () => ({ result: readRecord(BIG) }))

  const targeted = await $.tool.call({ tool: 'Read', file_path: '/a.ts', offset: 10, limit: 2000 })
  expect((targeted.result as { file: { content: string } }).file.content).toBe(BIG)

  const failed = await $.tool.call({ tool: 'Read', file_path: '/a.ts' })
  expect((failed.result as { file: { content: string } }).file.content).toBe(BIG)
})

test('a large MCP output is condensed, keeping its shape', async ($, on) => {
  on('model.complete', () => ({ value: { isAnswered: true, text: 'condensed!', usage: USAGE } }))
  on('tool.call', () => ({ result: [{ type: 'text', text: BIG }], text: BIG }))

  const r = await $.tool.call({ tool: 'mcp__drive__read_file', id: 'x' })
  const blocks = r.result as { type: string; text: string }[]
  expect(blocks.length).toBe(1)
  expect(blocks[0]?.text).toContain('condensed!')
})

const bashRec = (stdout: string) => ({ stdout, stderr: 'warn: x', interrupted: false, returnCodeInterpretation: 'ok' })
const answer = (text: string) => () => ({ value: { isAnswered: true as const, text, usage: USAGE } })

test('large Bash stdout is condensed, other fields kept', async ($, on) => {
  let asked = ''
  on('model.complete', (_, e) => { asked = e.prompt; return answer('## Relevant excerpts\nline 2')() })
  on('tool.call', () => ({ result: bashRec(BIG) }))
  const r = await $.tool.call({ tool: 'Bash', command: 'make build', description: 'Build it' })
  const rec = r.result as { stdout: string; stderr: string; returnCodeInterpretation: string }
  expect(rec.stdout).toContain('[input-router]')
  expect(rec.stdout).toContain('# raw')
  expect(rec.stderr).toBe('warn: x')
  expect(rec.returnCodeInterpretation).toBe('ok')
  expect(asked).toContain('Build it')
})

test('Bash passes through: small, targeted, # raw, interrupted, background, subagent', async ($, on) => {
  on('model.complete', answer('short'))
  let rec: Record<string, unknown> = bashRec(BIG)
  on('tool.call', () => ({ result: rec }))
  const out = async (args: Record<string, unknown>) =>
    ((await $.tool.call({ tool: 'Bash', ...args } as never)).result as { stdout: string }).stdout

  for (const command of ['sed -n 1,900p f', 'journalctl | tail -500', 'grep -n foo -r .', 'cat big # raw'])
    expect(await out({ command })).toBe(BIG)
  expect(await out({ command: 'cat big', agentId: 'sub1' })).toBe(BIG)
  rec = { ...bashRec(BIG), interrupted: true }
  expect(await out({ command: 'cat big' })).toBe(BIG)
  rec = { ...bashRec(BIG), backgroundTaskId: 'b1' }
  expect(await out({ command: 'cat big' })).toBe(BIG)
  rec = bashRec('small output')
  expect(await out({ command: 'cat small' })).toBe('small output')
})

test('Bash keeps raw when condensing saves under half', async ($, on) => {
  on('model.complete', answer(BIG.slice(0, Math.floor(BIG.length * 0.6))))
  on('tool.call', () => ({ result: bashRec(BIG) }))
  const r = await $.tool.call({ tool: 'Bash', command: 'cat big' })
  expect((r.result as { stdout: string }).stdout).toBe(BIG)
})
