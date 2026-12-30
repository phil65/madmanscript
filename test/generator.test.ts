import { describe, expect, test } from 'bun:test'
import { type CodeError } from '../src/code.js'
import { generatorOf } from '../src/generator.js'

const LIMITS = { timeout: 2000, most: 10_000 }
/** Always the same for a name, as the dice of a place are. */
const roll = (name: string) => ({ low: 0, half: 0.5, high: 0.999 })[name] ?? 0.25
const make = (text: string, input: unknown = {}) => generatorOf(text, LIMITS).make(input, roll)
const wrong = async (text: string): Promise<CodeError> => {
  try {
    await make(text)
  } catch (error) {
    return error as CodeError
  }
  throw new Error('it ran')
}
const says = async (text: string) => {
  const { message, line, kind } = await wrong(text)
  return [message.split('\n')[0], line, kind]
}

describe('a file that makes data', () => {
  test('is TypeScript with a function and constants', async () => {
    const text = `import type { Dice } from 'somewhere'
interface Size { wide: number }
export const room: Size = { wide: 3 }
const twice = (n: number): number => n * 2
export default function box(size: Size, dice: Dice) {
  return { wide: twice(size.wide!), room } as const
}
export const other = 'after'`
    const generator = generatorOf(text, LIMITS)
    expect(await generator.make({ wide: 4 }, roll)).toEqual({ wide: 8, room: { wide: 3 } })
    expect(await generator.constants(['room', 'else', 'other'])).toEqual({ room: { wide: 3 }, other: 'after' })
  })

  test.each([
    'export default (n) => n + 1',
    'export default async (n) => n + 1',
    'export const größe = 1\nexport default function häuser(n) { return n + größe }',
    'export default function (n) { return n + 1 }',
    'function more(n) { return n + 1 }\nexport default more',
    '// export default nothing\nconst text = `\nexport default 5`\nexport default async function more(n) { return n + 1 }',
  ])('%s', async (text) => {
    expect(await make(text, 4)).toBe(5)
  })

  test('has dice by name', async () => {
    const text = `export default (_, dice) => [
      dice.between('half', 2, 4), dice.whole('low', 1, 6), dice.whole('high', 1, 6), dice.pick('half', ['a', 'b', 'c']),
      dice.chance('half', 0.5), dice.chance('half', 0.51),
    ]`
    expect(await make(text)).toEqual([3, 1, 6, 'b', false, true])
    expect(await says('export default (_, dice) => {\n  return dice.between(2, 4) + dice.pick(["a"])\n}')).toEqual([
      expect.stringContaining('a name of its own for each decision'),
      2,
      'run',
    ])
  })

  test('begins anew with each call', async () => {
    const generator = generatorOf('let calls = 0\nexport default () => ++calls', LIMITS)
    expect([await generator.make(0, roll), await generator.make(0, roll)]).toEqual([1, 1])
  })

  test('always makes the same', async () => {
    const at2 = (code: string) => says(`export default () => {\n  return ${code}\n}`)
    expect(await at2('Math.random()')).toEqual([expect.stringContaining('take dice.between'), 2, 'run'])
    for (const code of ['Date.now()', 'new Date()', 'crypto.randomUUID()'])
      expect(await at2(code)).toEqual([expect.stringContaining('there is no clock here'), 2, 'run'])
    // Not by the back door either, and nothing that is there in some engines only.
    for (const code of [`require('crypto').randomUUID()`, `require('buffer')`, `Buffer.from('a')`])
      expect((await wrong(`export default () => ${code}`)).kind).toBe('run')
    for (const code of [
      `import D from 'Date'\nexport default () => D.now()`,
      `import { randomUUID } from 'crypto'\nexport default () => randomUUID()`,
    ])
      expect((await wrong(code)).kind).toBe('run')
    expect(await make(`export default () => ['ä', 'z', 'a', 'B'].sort((a, b) => a.localeCompare(b))`)).toEqual([
      'B',
      'a',
      'z',
      'ä',
    ])
    // The last digits, in which engines differ, are cut off.
    expect(await make('export default () => Math.sin(1)')).toBe(0.841470984808)
  })

  test('reaches nothing outside', async () => {
    const names = ['fetch', 'process', 'Bun', 'require', 'window', 'document', 'WebSocket', 'XMLHttpRequest']
    expect(await make(`export default () => [${names.map((name) => `typeof ${name}`).join(', ')}]`)).toEqual(
      names.map((name) => (name === 'require' ? expect.any(String) : 'undefined')),
    )
    expect(
      await says(`import { readFileSync } from 'node:fs'\nexport default () => readFileSync('/etc/passwd')`),
    ).toEqual([expect.stringContaining('Cannot import'), 1, 'run'])
    expect((await wrong(`export default () => require('node:fs').readFileSync('/etc/passwd', 'utf8')`)).kind).toBe(
      'run',
    )
    expect((await wrong(`export default () => ({}).constructor.constructor('return process')().env`)).kind).toBe('run')
  })

  test('comes to an end', async () => {
    const generator = generatorOf('export default () => {\n  while (true) {}\n}', { timeout: 100, most: 1000 })
    await expect(generator.make(0, roll)).rejects.toMatchObject({ kind: 'endless' })
    const slow = 'export default (text) => /^(a+)+$/.test(text)'
    expect(await says(slow)).toEqual([expect.stringContaining('could take too long'), 1, 'read'])
    const stop = new AbortController()
    const long = generatorOf('export default () => {\n  while (true) {}\n}', LIMITS).make(0, roll, {
      signal: stop.signal,
    })
    stop.abort()
    await expect(long).rejects.toThrow()
  })

  test('makes no more than it may', async () => {
    await expect(make('export default () => "x".repeat(20000)')).rejects.toThrow('it gives back more than 10 kB')
    // What it logs doesn't count.
    expect(await make('export default () => {\n  console.log("x".repeat(20000))\n  return 5\n}')).toBe(5)
    const text = 'export const small = 1\nexport const big = "x".repeat(20000)\nexport default () => 1'
    const generator = generatorOf(text, LIMITS)
    expect(await generator.constants(['small'])).toEqual({ small: 1 })
    await expect(generator.constants(['big'])).rejects.toThrow('big is more than 10 kB')
    expect(await generator.constants(['toString'])).toEqual({})
    const names = 'export const all = 1\nexport const name = 2\nexport default () => 1'
    expect(await generatorOf(names, LIMITS).constants(['all', 'name'])).toEqual({ all: 1, name: 2 })
  })

  test('is no longer than it may be', async () => {
    expect(await says(`export default () => 1 //${' '.repeat(150_000)}`)).toEqual([
      'it is longer than 150,000 letters',
      undefined,
      'read',
    ])
    const exports = Array.from({ length: 30 }, (_, i) => `export const a${i} = 0`).join('\n')
    expect((await wrong(`${exports}\nexport default () => 1`)).message).toBe('it exports more than 20 things')
    expect((await wrong(`export default () => ${'['.repeat(60_000)}${']'.repeat(60_000)}`)).message).toBe(
      'it is nested too deeply',
    )
  }, 20_000)

  test('has its mistakes told with the line in the file', async () => {
    expect(await says('export const a = 1\nexport default (n) => {\n  return n.x.y\n}')).toEqual([
      expect.stringContaining('undefined'),
      3,
      'run',
    ])
    expect(await says('export const a = 1\nexport default (n) => {\n  retrun n\n}')).toEqual([
      expect.stringContaining('SyntaxError'),
      3,
      'read',
    ])
    // Every line keeps its number, however the export is written.
    for (const text of ['export\ndefault (n) => {\n  return n.x.y\n}', 'export default\n(n) => {\n  return n.x.y\n}'])
      expect(await says(text)).toEqual([expect.stringContaining('undefined'), 3, 'run'])
    expect(await says('function box() {}')).toEqual([
      expect.stringContaining('no "export default function"'),
      undefined,
      'read',
    ])
    expect(await says('const a = 1\nexport { a }')).toEqual([expect.stringContaining('export const'), 2, 'read'])
    expect(await says('export default 5')).toEqual([
      'what "export default" stands before is no function',
      undefined,
      'run',
    ])
  })
})

describe('what the host lets a file call', () => {
  const widths = { functions: { measure: (text: unknown, size: unknown) => String(text).length * Number(size) * 0.5 } }
  const text = `export const wide = measure('four', 10)
export default function label({ text }) {
  return { text, wide: measure(text, 12), box: both(text) }
}`

  test('gives back numbers and plain data', async () => {
    const both = (word: unknown) => ({ word, letters: String(word).length })
    const generator = generatorOf(text, { ...LIMITS, functions: { ...widths.functions, both } })
    expect(await generator.make({ text: 'abc' }, roll)).toEqual({
      text: 'abc',
      wide: 18,
      box: { word: 'abc', letters: 3 },
    })
    expect(await generator.constants(['wide'])).toEqual({ wide: 20 })
  })

  test('is unknown to a file that was not given it', async () => {
    expect((await says(text))[0]).toContain('measure')
  })

  test('cannot stand in the place of what is refused', async () => {
    const generator = generatorOf('export default () => Date.now()', { ...LIMITS, functions: { Date: () => 1 } })
    await expect(generator.make({}, roll)).rejects.toThrow('no clock')
  })
})
