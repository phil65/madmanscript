import { describe, expect, test } from 'bun:test'
import { type FileRun, openFile, type RunEvent, type RunSettings, type SavedRun } from '../src/index.js'

const LIMITS = { timeout: 1000, most: 10_000 }
type Ask = Extract<RunEvent, { type: 'ask' }>
type Answers = (event: Ask) => unknown

/** Runs a body to its end, `answers` in front of it: null declines. */
async function play(body: string, answers: Answers = () => ({}), settings: RunSettings = {}) {
  const file = await openFile(`export default async function talk(input) {\n${body}\n}`, LIMITS)
  const events: RunEvent[] = []
  const run: FileRun = file.start(null, {
    ...settings,
    on: (event) => {
      events.push(event)
      settings.on?.(event)
      if (event.type !== 'ask') return
      const answer = answers(event)
      if (answer === null) run.decline(event.id)
      else if (answer !== undefined) run.answer(event.id, answer)
    },
  })
  return { run, events, result: await run.result }
}
const failing = (body: string, settings?: RunSettings) =>
  play(body, undefined, settings).then(
    () => undefined,
    ({ message, line }: { message: string; line?: number }) => [message, line],
  )

describe('a question', () => {
  const DAYS = `return await ask('How long?', {
    days: { type: 'integer', minimum: 1, maximum: 9, default: 3 },
    note: { type: 'string', optional: true },
  })`

  test('is a message and a JSON Schema, and gets its defaults', async () => {
    const { events, result } = await play(DAYS)
    expect(result).toEqual({ days: 3 })
    expect(events[0]).toMatchObject({
      type: 'ask',
      id: '1',
      message: 'How long?',
      line: 2,
      schema: {
        type: 'object',
        properties: { days: { type: 'integer', minimum: 1, maximum: 9, default: 3 }, note: { type: 'string' } },
        required: ['days'],
      },
    })
    expect(events[1]).toEqual({ type: 'done', id: '1', value: { days: 3 } })
  })

  test('stays open until the answer fits', async () => {
    const file = await openFile(`export default async () => {\n${DAYS}\n}`, LIMITS)
    const asked = Promise.withResolvers<string>()
    const run = file.start(null, { on: (event) => event.type === 'ask' && asked.resolve(event.id) })
    const id = await asked.promise
    expect(run.answer(id, { days: 12, more: 1 })).toEqual([
      { field: 'more', message: 'nobody asked for "more": there is days or note' },
      { field: 'days', message: 'days must be a whole number from 1 up to 9, got 12' },
    ])
    expect(run.answer(id, { days: 2 })).toEqual([])
    expect(run.answer(id, { days: 4 })).toEqual([{ message: 'it is answered already' }])
    expect(await run.result).toEqual({ days: 2 })
  })

  test('without fields is a yes or no', async () => {
    const body = `return (await ask('Really?')) ? 'yes' : 'no'`
    expect((await play(body)).result).toBe('yes')
    expect((await play(body, () => null)).result).toBe('no')
  })

  test('that is written wrong says so, with its line', async () => {
    expect(await failing(`const a = 1\nawait ask('Which?', { x: { type: 'integer', min: 1 } })`)).toEqual([
      'field "x": nothing is called "min" here; did you mean "minimum"?',
      3,
    ])
    expect(await failing(`await ask()`)).toEqual([expect.stringContaining('the question is missing'), 2])
    expect(await failing(`await ask('A?', {}, { view: [{ id: 'a' }] })`)).toEqual([
      expect.stringContaining("'root'"),
      2,
    ])
  })
})

describe('what is shown', () => {
  test('only the wrappers know the names of the host calls', async () => {
    const text = `show([typeof __call, typeof __show, typeof __input])
      return [String(show), String(ask), String(tools.read), new Error().stack]`
    const once = () => play(text, undefined, { tools: { read: () => 1 } })
    const { events, result } = await once()
    expect(events[0]).toMatchObject({ data: ['undefined', 'undefined', 'undefined'] })
    expect(result).toEqual((await once()).result)
  })

  test('goes on at once and can be changed', async () => {
    const { events, result } = await play(
      `const bar = show({ done: 0 })\nbar.update({ done: 1 })\nshow('text')\nreturn 5`,
    )
    expect(result).toBe(5)
    expect(events).toEqual([
      { type: 'show', id: 'show-1', data: { done: 0 }, line: 2 },
      { type: 'show', id: 'show-1', data: { done: 1 }, update: true, line: 3 },
      { type: 'show', id: 'show-3', data: 'text', line: 4 },
    ])
  })
})

describe('a tool', () => {
  const tools = {
    twice: async (n: number) => n * 2,
    git: { log: () => ['a', 'b'], push: () => Promise.reject(new Error('no rights')) },
  }

  test('is called by name, also in groups, several at a time', async () => {
    const { events, result } = await play(`return await Promise.all([tools.twice(4), tools.git.log()])`, undefined, {
      tools,
    })
    expect(result).toEqual([8, ['a', 'b']])
    expect(events[0]).toEqual({ type: 'call', id: '1', name: 'twice', input: 4, line: 2 })
    expect(events.filter(({ type }) => type === 'done')).toHaveLength(2)
  })

  test('that fails can be caught, and else has the line of the call', async () => {
    const caught = `try { await tools.git.push() } catch (error) { return error.message }`
    expect((await play(caught, undefined, { tools })).result).toBe('no rights')
    expect(await failing(`const a = 1\nawait tools.git.push()`, { tools })).toEqual(['no rights', 3])
  })

  test('waits for a yes where the host wants that: step by step', async () => {
    const seen: string[] = []
    const step = async (yes: boolean) => {
      const file = await openFile('export default async () => {\n  return await tools.twice(2)\n}', LIMITS)
      const run = file.start(null, {
        tools: { twice: (n: number) => (seen.push('ran'), n * 2) },
        confirm: () => true,
        on: (event) => {
          if (event.type !== 'call') return
          seen.push(`waits ${event.waits}`)
          if (yes) run.answer(event.id)
          else run.decline(event.id)
        },
      })
      return run.result
    }
    expect(await step(true)).toBe(4)
    expect(seen).toEqual(['waits true', 'ran'])
    await expect(step(false)).rejects.toMatchObject({ message: 'twice was declined', line: 2 })
    expect(seen).toEqual(['waits true', 'ran', 'waits true'])
  })
})

describe('time', () => {
  test('that somebody thinks does not count, and nothing is done or told twice', async () => {
    let worked = 0
    const text = `export default async () => {
      show('begin')
      const a = await tools.work()
      const b = await ask('Go on?', { n: { type: 'number' } })
      const c = await tools.work()
      return [a, b.n, c]
    }`
    const file = await openFile(text, { ...LIMITS, timeout: 100 })
    const events: RunEvent[] = []
    const run = file.start(null, {
      tools: { work: () => ++worked },
      on: (event) => {
        events.push(event)
        if (event.type === 'ask') setTimeout(() => run.answer(event.id, { n: 7 }), 350)
      },
    })
    expect(await run.result).toEqual([1, 7, 2])
    expect(events.map(({ type }) => type)).toEqual(['show', 'call', 'done', 'ask', 'done', 'call', 'done'])
  })

  test('of the program itself does: an endless one ends, also after an answer', async () => {
    const file = await openFile(`export default async () => { await ask('Go?'); while (true) {} }`, {
      ...LIMITS,
      timeout: 100,
    })
    const run = file.start(null, { on: (event) => event.type === 'ask' && run.answer(event.id) })
    await expect(run.result).rejects.toMatchObject({ kind: 'endless' })
  })

  test('is over when it is stopped', async () => {
    const file = await openFile(`export default async () => await ask('Go?')`, LIMITS)
    const run = file.start(null, { on: () => run.stop() })
    await expect(run.result).rejects.toThrow('stopped')
  })
})

describe('a saved run', () => {
  const text = `export default async () => {
    const cost = await tools.price('boat')
    const yes = await ask('Pay ' + cost + '?', { tip: { type: 'number', default: 1 } })
    return cost + yes.tip
  }`
  /** Until it asks, as if the process ended then. */
  const begun = async (): Promise<SavedRun> => {
    const file = await openFile(text, LIMITS)
    const asked = Promise.withResolvers<void>()
    const run = file.start(null, { tools: { price: () => 20 }, on: ({ type }) => type === 'ask' && asked.resolve() })
    await asked.promise
    const saved = JSON.parse(JSON.stringify(await run.save())) as SavedRun
    run.stop()
    return saved
  }

  test('goes on elsewhere without calling a tool again, and tells a new page all of it', async () => {
    const saved = await begun()
    expect(saved).toEqual({
      version: 0,
      tools: { price: true },
      calls: [{ id: '1', name: 'price', input: 'boat', value: 20 }],
    })
    const events: string[] = []
    const price = () => {
      throw new Error('called again')
    }
    const run: FileRun = (await openFile(text, LIMITS)).start(null, {
      saved,
      tools: { price },
      on: (event) => {
        events.push(event.type)
        if (event.type === 'ask') run.answer(event.id, { tip: 2 })
      },
    })
    expect(await run.result).toBe(22)
    expect(events).toEqual(['call', 'done', 'ask', 'done'])
  })

  test('says when the file is another one now', async () => {
    const other = await openFile(text.replace("'boat'", "'car'"), LIMITS)
    const run = other.start(null, { saved: await begun(), tools: { price: () => 5 } })
    await expect(run.result).rejects.toThrow('goes another way than before')
  })

  test('has answers in the order they came', async () => {
    const both = `export default async () => {
      const order = []
      await Promise.all(['a', 'b'].map(async (name) => { await ask(name); order.push(name); await tools.note(name) }))
      return order
    }`
    const file = await openFile(both, LIMITS)
    const ids: string[] = []
    const run: FileRun = file.start(null, {
      tools: { note: (name: string) => name },
      on: (event) => {
        if (event.type === 'ask' && ids.push(event.id) === 2) for (const id of ids.reverse()) run.answer(id)
      },
    })
    expect(await run.result).toEqual(['b', 'a'])
    const again = file.start(null, { saved: await run.save(), tools: { note: () => 'called again' } })
    expect(await again.result).toEqual(['b', 'a'])
  })
})

test('takes turns: all that is open once it only waits', async () => {
  const text = `export default async () => {
    const [a, b] = await Promise.all([ask('A?'), tools.slow().then(() => ask('B?'))])
    await ask('C?')
    return [a, b]
  }`
  const run = (await openFile(text, LIMITS)).start(null, { tools: { slow: () => Bun.sleep(40) } })
  const turns: string[][] = []
  for (let open = await run.turn(); open.length; open = await run.turn()) {
    turns.push(open.map((one) => (one.type === 'ask' ? one.message : one.name)))
    for (const { id } of open) run.answer(id)
  }
  expect(turns).toEqual([['A?', 'B?'], ['C?']])
  expect(await run.result).toEqual([{}, {}])
})

test('a tool may have dots in its name', async () => {
  const text = `export default async () => await tools.git['log.short']('x')`
  const run = (await openFile(text, LIMITS)).start(null, { tools: { git: { 'log.short': (given: string) => given } } })
  expect(await run.result).toBe('x')
})
