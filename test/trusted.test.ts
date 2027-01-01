import { describe, expect, test } from 'bun:test'
import { generatorOf } from '../src/index.js'

const LIMITS = { timeout: 2000, most: 200_000 }
const roll = () => 0.37

describe('a text the host vouches for', () => {
  const both = async (body: string) => {
    const text = `export default function f(where, dice) {\n${body}\n}`
    const run = (trusted: boolean) =>
      generatorOf(text, { ...LIMITS, trusted })
        .make({}, roll)
        .catch(({ message, line }) => ({ message, line }))
    const own = await run(true)
    expect(own, body).toEqual(await run(false))
    return own
  }
  const names = Object.getOwnPropertyNames(Math).filter((name) => typeof Math[name as 'sin'] === 'function')
  const given =
    '|0|-0|NaN|-Infinity|0.3|-0.7|2.5|1000|1234567.891|1e-13|"3"|"x"|null|undefined|true|[]|[3]|{}|{ valueOf() { return 0.4 } }|1n|Symbol.iterator|1, 2|3, -4, 12|0.5, "2"|-0, 0|...[1, 5, 3]|...Array.from({ length: 5000 }, (_, i) => i)'

  test('gets the same for every Math function', async () => {
    const calls = given.split('|').map((one) => `() => name(${one})`)
    const body = (name: string) => `const name = Math.${name}; return [${calls.join(', ')}].map((call) => {
      try { const n = call(); return Object.is(n, -0) ? "-0" : typeof n + String(n) } catch (e) { return e.name + e.message } })`
    for (const name of names) {
      const found = (await both(body(name))) as string[]
      expect(found).toHaveLength(calls.length)
    }
  })

  test('gets the same when Math is looked at, changed or refused', async () => {
    for (const body of [
      'return [Object.keys(Math), Object.getOwnPropertyNames(Math), JSON.stringify(Math), typeof Math]',
      'return [String(Math), Math.toString(), Math.PI]',
      'return "ä".localeCompare("z")',
      'return Object.getOwnPropertyNames(Math).map((n) => { const d = Object.getOwnPropertyDescriptor(Math, n); return [n, String(d.value), d.value.name, d.value.length, d.writable, d.enumerable, d.configurable] })',
      'Math.floor = () => 0; return [Math.floor(3.7), dice.pick("a", [1, 2, 3]), dice.whole("b", 1, 6)]',
      'Math.PI = 3',
      'Math = 3',
      'const Math = { sin: () => 4 }; return Math.sin(1)',
      'return [1, 2, 3].map(Math.sin)',
      'const { sin, PI } = Math; return [sin(1), PI]',
      '\n\nreturn Math.random()',
      '\nreturn Math.foo(1)',
      'return Date.now()',
    ])
      await both(body)
  })

  test('leaves nothing behind for the next', async () => {
    await both('Math.sin = () => 7; Math.own = 1; return Math.sin(1)')
    expect(await both('return [Math.sin(1), Math.own]')).toEqual([0.841470984808, null])
  })

  test('keeps the guard where a name of the host could hide a built-in', async () => {
    const text = 'export default () => /^(a+)+$/.test("a")'
    const options = { ...LIMITS, trusted: true }
    expect(await generatorOf(text, options).make({}, roll)).toBe(true)
    for (const names of [
      { functions: { Object: () => 1 } },
      { during: ['add'] },
      { helpers: ['Math'] },
      { refuse: { Object: 'no' } },
    ])
      expect(() => generatorOf(text, { ...options, ...names })).toThrow('could take too long')
    const own = 'const Object = {}\nexport default () => Math.sin(1)'
    expect(await generatorOf(own, options).make({}, roll)).toBe(0.841470984808)
    // Only a name that is the same has a say: with the guard this one would be refused.
    const like = '// String lights\nconst facadeObject = 1\nexport default () => /^(a+)+$/.test("a")'
    expect(await generatorOf(like, options).make({}, roll)).toBe(true)
  })
})
