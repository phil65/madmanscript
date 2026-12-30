import { describe, expect, test } from 'bun:test'
import {
  fits,
  type GraphError,
  type GraphPlan,
  type GraphRunOptions,
  memoryStore,
  openGraph,
  workers,
} from '../src/graph.js'
import { openFile } from '../src/index.js'
import { checked, type Port } from '../src/ports.js'
import { HOST } from './graph/host.js'

const LIMITS = { timeout: 1000, most: 100_000 }
const FILES = {
  list: `export const input = { count: { type: 'integer', minimum: 0, maximum: 9 }, without: { type: 'string', default: '' } }
export const gives = { items: { type: 'array', items: { type: 'object', properties: {
  id: { type: 'string' }, size: { type: 'integer', minimum: 0, maximum: 100 }, note: { type: 'string' } } } } }
export default ({ count, without }, dice) => ({ items: Array.from({ length: count }, (_, i) => (
  { id: 'n' + i, size: i, note: 'about ' + count })).filter(({ id }) => id !== without) })`,
  grow: `export const options = { by: { type: 'integer', minimum: 1, maximum: 9, default: 1 } }
export const input = { item: { type: 'object', properties: { size: { type: 'integer', minimum: 0, maximum: 100 } } } }
export const gives = { size: { type: 'integer' }, luck: { type: 'number' } }
export default function grow({ item }, dice, set) {
  if (item.size === 7) throw new Error('seven')
  return { size: item.size + set.by, luck: dice.between('luck', 0, 1) }
}`,
  sum: `export const input = { all: { type: 'array', items: { type: 'integer' } } }
export const gives = { sum: { type: 'integer' } }
export default ({ all }) => ({ sum: all.reduce((a, b) => a + b, 0) })`,
}
const PLAN: GraphPlan = {
  input: { count: { type: 'integer', minimum: 0, maximum: 9 }, without: { type: 'string', default: '' } },
  nodes: {
    sum: { file: 'sum', input: { all: { from: 'grow.size' } } },
    grow: { file: 'grow', each: 'item', by: 'id', input: { item: { from: 'list.items' } } },
    list: { file: 'list', input: { count: { from: 'input.count' }, without: { from: 'input.without' } } },
  },
  gives: { sum: 'sum.sum', luck: 'grow.luck' },
}
const open = (plan: GraphPlan = PLAN, files: Record<string, string> = FILES) =>
  openGraph(plan, { ...HOST, ...LIMITS, files })
const failing = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => undefined,
    (error: GraphError) => error,
  )
  if (!error) throw new Error('nothing was wrong')
  return error
}
const pool = (size = 3, grace?: number) =>
  workers(() => new Worker(new URL('./graph/worker.ts', import.meta.url).href), { size, ...(grace && { grace }) })

describe('what a file takes and gives', () => {
  const file = (input: string, body: string, gives = "{ n: { type: 'integer', minimum: 0 } }") =>
    openFile(`export const input = ${input}\nexport const gives = {\n  ...{},\n  ${gives.slice(1, -1)}}\n${body}`, {
      ...HOST,
      ...LIMITS,
    })

  test('is held to it, with the defaults filled in', async () => {
    const own = await file(
      "{ a: { type: 'integer' }, b: { type: 'integer', default: 2 } }",
      'export default ({ a, b }) => ({ n: a + b })',
    )
    expect(await own.make({ a: 1 })).toEqual({ n: 3 })
    expect(own.gives).toEqual({ n: { type: 'integer', minimum: 0 } })
    await expect(own.make({ a: 1.5, c: 1 })).rejects.toMatchObject({
      message: 'its input: c isn\'t declared; there is "a" or "b"\nits input: a must be a whole number, got 1.5',
      line: 1,
    })
    await expect(own.make({ a: -9 })).rejects.toMatchObject({
      message: 'what it gives back: n must be a whole number from 0, got -7',
      line: 4,
    })
    expect(await own.start({ a: 5 }).result).toEqual({ n: 7 })
  })

  test('has objects, lists and kinds of the host', async () => {
    const list =
      "{ all: { type: 'array', items: { type: 'object', properties: { n: { kind: 'even' }, w: { type: 'number', optional: true } } } } }"
    const own = await file(list, 'export default ({ all }) => ({ n: all.length, seen: undefined })')
    expect(await own.make({ all: [{ n: 2, more: 1 }] })).toEqual({ n: 1 })
    await expect(own.make({ all: [{ n: 2 }, { n: 3, w: 'x' }, {}] })).rejects.toThrow(
      'its input: all[1].n is no even: 3 is odd\nits input: all[1].w must be a number, got "x"\nits input: all[2].n is missing',
    )
  })

  test.each([
    ["{ a: { kind: 'evn' } }", 'input a: nobody here knows the kind "evn": there is "even"'],
    [
      "{ a: { type: 'text' } }",
      'input a: type must be "string", "number", "integer", "boolean", "array" or "object", or',
    ],
    [
      "{ a: { type: 'array', items: { type: 'number', min: 1 } } }",
      'input a: items: nothing is called "min" here; did you',
    ],
    ["{ type: 'object', properties: {} }", 'input has only the fields by their names'],
  ])('can be declared wrong: %s', async (input, message) => {
    await expect(file(input, 'export default () => ({ n: 1 })')).rejects.toThrow(message)
  })

  test('has a size with its defaults, too', async () => {
    const text = `const a = { type: 'string', default: '${'x'.repeat(40)}' }
export const gives = { all: { type: 'array', items: { type: 'object', properties: { a } } } }
export default () => ({ all: Array.from({ length: 20 }, () => ({})) })`
    const own = await openFile(text, { ...LIMITS, most: 300 })
    await expect(own.make({})).rejects.toThrow('it gives back more than 0.3 kB')
    await expect(own.start({}).result).rejects.toThrow('it gives back more than 0.3 kB')
    expect(await own.together([{ input: {} }, { input: {} }])).toBeUndefined()
  })

  test('has no gaps in a list, whatever the check of a kind says to null', async () => {
    const own = await file(
      "{ all: { type: 'array', items: { kind: 'even' } } }",
      'export default ({ all }) => ({ n: 1 })',
    )
    await expect(own.make({ all: [2, null] })).rejects.toThrow('its input: all[1] is missing')
  })

  test('says nothing about files without', async () => {
    const own = await openFile('export default (n) => n + 1', LIMITS)
    expect([await own.make(1), own.input, own.gives]).toEqual([2, undefined, undefined])
    const theirs = await openFile('export const input = 5\nexport default (n) => n', { ...LIMITS, exports: ['input'] })
    expect([await theirs.make(1), theirs.input, theirs.constants]).toEqual([1, undefined, { input: 5 }])
  })
})

const text: Port = { type: 'string' }
const whole = (minimum?: number, maximum?: number): Port => ({
  type: 'integer',
  ...(minimum !== undefined && { minimum }),
  ...(maximum !== undefined && { maximum }),
})
const object = (properties: Record<string, Port>): Port => ({ type: 'object', properties })
const list = (items: Port): Port => ({ type: 'array', items })

describe('whether one port fits another', () => {
  test.each<[Port, Port, string, string?]>([
    [whole(1, 3), { type: 'number' }, 'yes'],
    [
      { type: 'number', minimum: 0, maximum: 100 },
      { type: 'number', minimum: 0, maximum: 50 },
      'maybe',
      'numbers from 0 to 100, but from 0 to 50 is taken',
    ],
    [whole(1, 3), whole(5), 'no', 'numbers from 1 to 3, but from 5 up is taken'],
    [{ type: 'number' }, whole(), 'maybe', 'not every number is a whole one'],
    [text, whole(), 'no', 'it is "string", but "integer" is taken'],
    [{ ...text, optional: true }, text, 'maybe', 'it may be missing, but it is needed'],
    [{ ...text, optional: true }, { type: 'string', default: '' }, 'yes'],
    [{ type: 'string', enum: ['a', 'b'] }, { type: 'string', enum: ['a', 'b', 'c'] }, 'yes'],
    [{ type: 'string', enum: ['a', 'b'] }, { type: 'string', enum: ['b', 'c'] }, 'maybe', `"a" isn't taken`],
    [{ type: 'string', enum: ['a'] }, { type: 'string', enum: ['c'] }, 'no', 'none of "a" is taken'],
    [text, { type: 'string', enum: ['c'] }, 'maybe', 'only "c" is taken'],
    [text, { type: 'string', format: 'date' }, 'maybe', 'not every text is a valid date'],
    [{ kind: 'house' }, { kind: 'house' }, 'yes'],
    [{ kind: 'house' }, { kind: 'plot' }, 'no', 'it is "house", but "plot" is taken'],
    [object({}), { kind: 'house' }, 'no', 'it is "object", but "house" is taken'],
    [object({ a: text, b: text }), object({ a: text, c: { ...text, optional: true } }), 'yes'],
    [list(object({ a: text })), list(object({ b: text })), 'no', 'each: it has no b, only "a"'],
    [
      list(object({ a: whole() })),
      list(object({ a: whole(1) })),
      'maybe',
      'each: a: numbers of any size, but from 1 up is taken',
    ],
  ])('%j into %j: %s', (...[from, to, how, why]) => {
    expect(fits(from, to)).toEqual({ fits: how, ...(why && { why }) } as ReturnType<typeof fits>)
  })

  test('keeps its word for every pair and value', () => {
    const plain: Port[] = [
      text,
      whole(),
      whole(0, 5),
      whole(3, 9),
      whole(7),
      { type: 'number', minimum: 0.5, maximum: 4 },
      { type: 'boolean' },
      { type: 'string', minLength: 2 },
      { type: 'string', maxLength: 1 },
      { type: 'string', format: 'date' },
      { type: 'string', enum: ['a', 'b'] },
      { type: 'string', enum: ['b', 'cc'] },
      { type: 'string', enum: ['cc'] },
      { type: 'integer', default: 4 },
      { type: 'string', optional: true },
      { type: 'integer', minimum: 0, optional: true },
      { kind: 'even' },
      { kind: 'even', optional: true },
    ]
    const values = [undefined, true, 0, 1, 3, 3.5, 4, 5, 8, -1, '', 'a', 'b', 'cc', 'long', '2026-12-30']
    const ports = [
      ...plain,
      ...plain.map((port) => object({ x: port })),
      ...plain.map(list),
      object({}),
      object({ x: text, y: text }),
    ]
    const all = [...values, ...values.map((x) => ({ x })), ...values.map((x) => [x]), {}, { x: 'a', y: 'b' }]
    for (const from of ports)
      for (const to of ports) {
        const { fits: how } = fits(from, to)
        for (const value of all) {
          const given = checked({ it: from }, { it: value }, { ...HOST, strict: true })
          // What is missing where it may be says nothing about the rest.
          if (given.faults.length || given.value.it === undefined) continue
          const fine = !checked({ it: to }, given.value, HOST).faults.length
          const inside = JSON.stringify(given.value.it)
          if (how === 'yes' && !fine) throw new Error(`${JSON.stringify([from, to])} fits, but not ${inside}`)
          // A kind and anything else don't fit by their names, whatever the values.
          const named = JSON.stringify([from, to]).includes('"kind"')
          if (how === 'no' && !named && fine && !/^(\{\}|\[null\])$/.test(inside))
            throw new Error(`${JSON.stringify([from, to])} doesn't fit, but ${inside} does`)
        }
      }
  })
})

describe('a graph', () => {
  test('says all that is wrong before anything runs', async () => {
    const { faults } = await failing(
      open(
        {
          nodes: {
            list: { file: 'list', input: { cuont: 3 }, set: { nope: 1 } },
            grow: { file: 'grow', each: 'items', input: { item: { from: 'list.itms' } } },
            sum: { file: 'sum', input: { all: { from: 'list.items' } } },
            late: { file: 'summ' },
            chat: { file: 'chat' },
            a: { file: 'sum', input: { all: { from: 'b.sum' } } },
            b: { file: 'sum', input: { all: { from: 'a.sum' } } },
          },
          gives: { sum: 'some.sum' },
        },
        {
          ...FILES,
          chat: "export const gives = { a: { type: 'string' } }\nexport default async () => ({ a: await ask('?') })",
        },
      ),
    )
    expect(faults.map(({ message }) => message)).toEqual([
      'list: list has no option "nope": leave it out, it has none at all',
      'list.cuont: list takes no such input; there is no input "cuont"; did you mean "count"?',
      "list.count: nothing is given: write a value, or { from: 'node.port' }",
      'grow: each must be the name of an input that is given a list, got "items"',
      'grow.item: list: there is no port "itms"; did you mean "items"?',
      'sum.all: list.items doesn\'t fit: each: it is "object", but "integer" is taken',
      'late: there is no file "summ"; did you mean "sum"?',
      'chat: chat uses ask, but in a graph a file only makes something: give it that as input',
      'a.all: b.sum doesn\'t fit: it is "integer", but "array" is taken',
      'b.all: a.sum doesn\'t fit: it is "integer", but "array" is taken',
      'gives.sum: there is no node "some"; there is input, list, grow, sum, late, chat, a or b',
      'goes in a circle: a needs b needs a',
    ])
  })

  test('knows its order and what only a run can show', async () => {
    const files = {
      ...FILES,
      sum: FILES.sum.replace("items: { type: 'integer' }", "items: { type: 'integer', minimum: 3 }"),
    }
    const graph = await open(PLAN, files)
    expect(graph.order).toEqual(['list', 'grow', 'sum'])
    expect(graph.maybe).toEqual(['sum.all from grow.size: each: numbers of any size, but from 3 up is taken'])
    expect(graph.gives.luck).toEqual({ type: 'array', items: { type: 'number' } })
    expect((await failing(graph.run({ count: 3 }))).faults[0]).toMatchObject({ node: 'sum', line: 1 })
  })

  const counts = async (plan: GraphPlan, input: unknown, options: GraphRunOptions) => {
    const { value, report } = await (await open(plan)).run(input, options)
    return {
      value,
      ran: Object.fromEntries(Object.entries(report.nodes).map(([name, { ran, kept }]) => [name, [ran, kept]])),
    }
  }

  test('runs what is wanted and not in the store', async () => {
    const store = memoryStore()
    const first = await counts(PLAN, { count: 5 }, { store })
    expect(first).toMatchObject({ value: { sum: 15 }, ran: { list: [1, 0], grow: [5, 0], sum: [1, 0] } })
    const again = await counts(PLAN, { count: 5 }, { store })
    expect(again).toEqual({ value: first.value, ran: { list: [0, 1], grow: [0, 5], sum: [0, 1] } })
    // The note of each item is another one, but grow doesn't declare it.
    expect((await counts(PLAN, { count: 6 }, { store })).ran).toEqual({ list: [1, 0], grow: [1, 5], sum: [1, 0] })
    expect((await counts(PLAN, { count: 5 }, { store, want: ['luck'] })).ran).toEqual({ list: [0, 1], grow: [0, 5] })
    expect((await counts(PLAN, { count: 5 }, { store, seed: 1 })).ran.grow).toEqual([5, 0])
    expect((await counts(PLAN, { count: 5 }, { store, version: '2' })).ran.grow).toEqual([5, 0])
  })

  test('has a seed for each item, by its place or a field', async () => {
    const byPlace = structuredClone(PLAN) as { nodes: { grow: { by?: string } } } & GraphPlan
    delete byPlace.nodes.grow.by
    const luck = async (plan: GraphPlan, without = '') =>
      (await counts(plan, { count: 5, without }, { want: ['luck'] })).value.luck as number[]
    const all = await luck(PLAN)
    expect(new Set(all).size).toBe(5)
    expect(await luck(PLAN, 'n2')).toEqual(all.filter((_, i) => i !== 2))
    const placed = await luck(byPlace)
    expect(await luck(byPlace, 'n2')).toEqual(placed.slice(0, 4))
  })

  test('tells node, item and line of what fails, and finishes the rest', async () => {
    const plan = structuredClone(PLAN) as { nodes: Record<string, unknown>; gives: Record<string, string> } & GraphPlan
    plan.nodes.other = { file: 'sum', input: { all: [1, 2] } }
    plan.gives.other = 'other.sum'
    const { faults, result } = await failing((await open(plan)).run({ count: 9 }))
    expect(faults).toEqual([{ node: 'grow', item: 7, line: 5, message: 'grow[7] (n7), grow line 5: seven' }])
    expect(result!.value).toEqual({ other: 3 })
    expect(result!.report.nodes.sum).toEqual({ ran: 0, kept: 0, starts: 0, ms: 0 })
  })

  test('keeps to what was checked, whatever becomes of the plan, the files and what it tells', async () => {
    const [plan, files] = [structuredClone(PLAN), { ...FILES }]
    const opening = openGraph(plan, { ...HOST, ...LIMITS, files })
    ;(plan.nodes.grow as { set?: object }).set = { by: 9 }
    files.sum = 'export default () => ({ sum: "anything" })'
    const graph = await opening
    files.grow = files.sum
    ;(graph.input.count as { maximum: number }).maximum = 100
    ;(graph.gives.sum as { type: string }).type = 'string'
    expect((await graph.run({ count: 3 })).value.sum).toBe(6)
    await expect(graph.run({ count: 10 })).rejects.toThrow('count must be a whole number from 0 up to 9')
  })

  test('takes nothing from the store that it would refuse itself', async () => {
    const files = {
      a: "export const gives = { a: { type: 'string' } }\nexport default () => ({ a: String(twice(1)).repeat(400) })",
    }
    const plan = { nodes: { a: { file: 'a' } }, gives: { a: 'a.a' } }
    const store = memoryStore()
    const run = async (options: object) =>
      (await openGraph(plan, { ...HOST, ...LIMITS, files, ...options })).run({}, { store })
    await run({})
    await expect(run({ most: 300 })).rejects.toThrow('more than 0.3 kB')
    await expect(run({ refuse: { twice: 'not here' } })).rejects.toThrow('not here')
  })

  test('knows only one zero', async () => {
    const files = {
      a: `export const options = { by: { type: 'number', minimum: -1, maximum: 1, default: 1 } }
export const gives = { a: { type: 'boolean' } }
export default (_, dice, set) => ({ a: Object.is(set.by, -0) })`,
    }
    for (const by of [0, -0]) {
      const plan = { nodes: { a: { file: 'a', set: { by } } }, gives: { a: 'a.a' } }
      expect((await (await openGraph(plan, { ...LIMITS, files })).run()).value).toEqual({ a: false })
    }
  })

  test('is the same with workers', async () => {
    const runner = pool()
    try {
      const graph = await open()
      const [here, there] = [await graph.run({ count: 6 }), await graph.run({ count: 6 }, { runner })]
      expect(JSON.stringify(there.value)).toBe(JSON.stringify(here.value))
      const wrong = [await failing(graph.run({ count: 9 })), await failing(graph.run({ count: 9 }, { runner }))]
      expect(wrong[1]!.faults).toEqual(wrong[0]!.faults)
    } finally {
      runner.close()
    }
  })

  describe('with one start for many items', () => {
    const itemsOf = (body: string, head = '') => ({
      list: `export const gives = { items: { type: 'array', items: { type: 'integer' } } }
export default () => ({ items: Array.from({ length: 30 }, (_, i) => i) })`,
      tiny: `${head}export const input = { n: { type: 'integer' } }
export const options = { by: { type: 'integer', minimum: 1, maximum: 3, default: 2 } }
export const gives = { n: { type: 'number', optional: true }, more: { type: 'array', items: { type: 'number' }, optional: true } }
export default function tiny({ n }, dice, set) { ${body} }`,
    })
    const plan = {
      nodes: { list: { file: 'list' }, tiny: { file: 'tiny', each: 'n', input: { n: { from: 'list.items' } } } },
      gives: { n: 'tiny.n', more: 'tiny.more' },
    }
    const both = async (files: Record<string, string>) => {
      const graph = await openGraph(plan, { ...HOST, ...LIMITS, files })
      const of = async (batch?: number) => {
        const { value, report } = await graph.run({}, { ...(batch && { batch }) })
        return { value: JSON.stringify(value), starts: report.nodes.tiny!.starts, ran: report.nodes.tiny!.ran }
      }
      const [single, many] = [await of(), await of(12)]
      expect(many.value).toBe(single.value)
      expect([single.starts, single.ran, many.ran]).toEqual([30, 30, 30])
      return many.starts
    }

    test.each<[string, string, string]>([
      [
        'dice, options and functions of the host',
        "return { n: twice(n) + dice.between('a', 0, set.by), more: [dice.whole('b', 1, 6), -0 * n] }",
        '',
      ],
      ['nothing at all', 'return {}', ''],
      ['no number', 'return { n: n === undefined || n > Infinity ? NaN : n }', ''],
      ['what the file keeps for itself', 'seen.push(n); return { n: seen.length }', 'const seen = []\n'],
      [
        'its options and dice',
        'set.by += 1; dice.more = (dice.more ?? 0) + 1; return { n: set.by * 10 + dice.more }',
        '',
      ],
      [
        'an expression that goes on',
        "return { n: 'aaaa'.replace(all, 'b').length + (all.test('aa') ? 1 : 0) }",
        'const all = /a/g\n',
      ],
      [
        'types',
        'const own: Size = { n }; return own',
        "import type {\n  Size,\n} from 'x'\nimport type { B } from 'y'\n",
      ],
    ])('gives the same: %s', async (...[, body, head]) => {
      expect(await both(itemsOf(body, head))).toBe(3)
    })

    // One try for each of the three, and then all of them singly.
    test.each([
      ['a built-in thing is changed', 'Array.prototype.sum = (Array.prototype.sum ?? 0) + 1; return { n: [].sum }'],
      ['a function has a field of its own', '[].values().constructor.x ??= n; return { n: [].values().constructor.x }'],
      ['a function of the host gets a field', 'twice.first ??= n; return { n: twice.first }'],
    ])('runs singly when %s', async (_, body) => {
      expect(await both(itemsOf(body))).toBe(33)
    })
    // Nothing of these is frozen or tried: the text says enough.
    test.each<[string, string, string?]>([
      [
        'a built-in thing nobody has looked at',
        'const { prototype: own } = URL; own.x = (own.x ?? 0) + 1; return { n: own.x }',
      ],
      [
        'something that goes on later',
        'const own = { n }; later(own); return own',
        'const later = async (own) => { await 0; await 0; own.n++ }\n',
      ],
      ['a promise by another way', 'const own = { n }; Array.fromAsync([0, 0]).then(() => { own.n++ }); return own'],
      ['an error that is caught', 'try { Array.prototype.x = n; return { n: 1 } } catch { return { n: 2 } }'],
      ['an error that is passed over', 'try { Array.prototype.x = n } finally { return { n: 2 } }'],
      ['whether something is frozen', 'return { n: Object.isFrozen(Array.prototype) ? 1 : 2 }'],
      ['the same by a text', "return { n: Object['isExtensible'](Array.prototype) ? 1 : 2 }"],
      ['the stack of an error', "return { n: new Error('x').stack.length }"],
    ])('is tried singly only: %s', async (...[, body, head]) => {
      const files = itemsOf(body, head)
      const file = await openFile(files.tiny, { ...HOST, ...LIMITS })
      expect(await file.together([{ input: { n: 1 } }, { input: { n: 2 } }])).toBeUndefined()
      expect(await both(files)).toBe(33)
    })

    test('tells the item and the line, and keeps what was made', async () => {
      const files = itemsOf("if (n === 14) throw new Error('fourteen')\nreturn { n }")
      const graph = await openGraph(plan, { ...HOST, ...LIMITS, files })
      const store = memoryStore()
      const { faults } = await failing(graph.run({}, { batch: 10, store }))
      expect(faults).toEqual([{ node: 'tiny', item: 14, line: 4, message: 'tiny[14], tiny line 4: fourteen' }])
      const { result } = await failing(graph.run({}, { batch: 10, store }))
      expect(result!.report.nodes.tiny!.kept).toBeGreaterThanOrEqual(14)
    })
  })

  const HANGING = {
    ...FILES,
    hang: "export const gives = { a: { type: 'string' } }\nexport default () => ({ a: hang() })",
    spin: "export const gives = { a: { type: 'string' } }\nexport default () => { while (true); }",
  }
  test('goes on beside a program that hangs, in itself or in the host', async () => {
    const runner = pool(2, 200)
    try {
      const plan = {
        ...PLAN,
        nodes: { ...PLAN.nodes, hang: { file: 'hang' }, spin: { file: 'spin' } },
        gives: { sum: 'sum.sum', a: 'hang.a', b: 'spin.a' },
      }
      const graph = await openGraph(plan, { ...HOST, timeout: 300, most: 10_000, files: HANGING })
      const { faults, result } = await failing(graph.run({ count: 5 }, { runner }))
      expect(faults.map(({ node }) => node).sort()).toEqual(['hang', 'spin'])
      expect(faults.find(({ node }) => node === 'hang')!.message).toBe('hang: it hangs: its worker was ended')
      expect(result!.value).toEqual({ sum: 15 })
      expect((await graph.run({ count: 5 }, { runner, want: ['sum'] })).value).toEqual({ sum: 15 })
    } finally {
      runner.close()
    }
  })

  test('can be cancelled', async () => {
    const runner = pool(1)
    try {
      const graph = await openGraph(
        { nodes: { hang: { file: 'hang' } }, gives: { a: 'hang.a' } },
        { ...HOST, timeout: 60_000, most: 1000, files: HANGING },
      )
      const stop = new AbortController()
      const run = graph.run({}, { runner, signal: stop.signal })
      setTimeout(() => stop.abort(new Error('enough')), 300)
      await expect(run).rejects.toThrow('enough')
      await run.catch(() => undefined)
      await expect(graph.run({}, { signal: AbortSignal.abort(new Error('before')) })).rejects.toThrow('before')
    } finally {
      runner.close()
    }
  })
})

describe('a worker', () => {
  const job = { text: '', items: [], set: {}, timeout: 60_000, most: 1 }
  /** One that does nothing by itself. */
  const fake = () => {
    const listeners = new Map<string, (event: unknown) => void>()
    const sent: unknown[] = []
    let ended = 0
    return {
      postMessage: (message: unknown) => void sent.push(message),
      terminate: () => ended++,
      addEventListener: (type: string, listener: (event: unknown) => void) => void listeners.set(type, listener),
      removeEventListener: (type: string) => void listeners.delete(type),
      ready: () => listeners.get('message')!({ data: { ready: true } }),
      seen: () => [sent.length, ended],
    }
  }
  /** Until it was started. */
  const turn = () => new Promise((resolve) => setTimeout(resolve, 0))

  test('gets no job that was cancelled just as it was ready', async () => {
    const [worker, stop] = [fake(), new AbortController()]
    const run = workers(() => worker).run(job, stop.signal)
    await turn()
    worker.ready()
    stop.abort(new Error('enough'))
    await expect(run).rejects.toThrow('enough')
    expect(worker.seen()).toEqual([0, 1])
  })

  test('is ended when all are closed just as it was ready', async () => {
    const worker = fake()
    const runner = workers(() => worker)
    const run = runner.run(job)
    await turn()
    worker.ready()
    runner.close()
    await expect(run).rejects.toThrow('closed')
    expect(worker.seen()).toEqual([0, 1])
  })

  test('is not waited for by a job that was cancelled', async () => {
    const [worker, stop] = [fake(), new AbortController()]
    const runner = workers(() => worker, { size: 1 })
    const first = runner.run(job)
    const second = runner.run(job, stop.signal)
    await turn()
    stop.abort(new Error('enough'))
    await expect(second).rejects.toThrow('enough')
    runner.close()
    await expect(first).rejects.toThrow('closed')
  })
})

test('the store forgets what was not asked for the longest', () => {
  const store = memoryStore(9)
  store.set('a', '11')
  store.set('b', '22')
  store.set('c', '33')
  store.get('a')
  store.set('d', '44')
  expect(['a', 'b', 'c', 'd'].map((key) => store.get(key))).toEqual(['11', undefined, '33', '44'])
  store.set('e', 'too much for it')
  expect(store.get('e')).toBeUndefined()
})
