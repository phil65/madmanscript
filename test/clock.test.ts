import { expect, test } from 'bun:test'
import {
  CodeError,
  codeOf,
  openFile,
  type RunEvent,
  type SavedRun,
  type Signal,
  type Tool,
  warmup,
} from '../src/index.js'

const limits = { timeout: 2000, most: 20_000 }
const clock = { ...limits, clock: true } as const

test('the interpreter’s clock, math and text comparison, with dice and the guard', async () => {
  const expression = `[Math.sin(1), 'ä'.localeCompare('z'), Math.random() < 1, crypto.randomUUID().length,
    new AbortController().signal.aborted, typeof AbortSignal.timeout, typeof Date.now()]`
  const file = await openFile(`export default (_, dice) => [...${expression}, dice.whole('a', 1, 3)]`, clock)
  const { value } = await codeOf('return ' + expression, limits)({})
  expect(await file.make(null, { roll: () => 0 })).toEqual([...(value as unknown[]), 1])
  expect(await file.together([{ input: 1 }])).toBeUndefined()
  await expect(openFile('export default () => /^(a+)+$/.test("a")', clock)).rejects.toThrow('could take too long')
})

test('another process gets the question, the time and the next ids, without 100 calls or the old events', async () => {
  const text = `export default async function count(n) {
    const when = Date.now()
    const progress = show(when)
    let sum = 0
    for (let i=0; i<n; i++) sum += (await tools.get(i)).length
    await ask('Ready?')
    progress.update(sum)
    show('finished')
    return [when, Date.now(), sum, await tools.get(n)]
  }`
  const file = await openFile(text, clock)
  let when = 0
  let calls = 0
  const run = file.start(100, {
    on: (event) => {
      if (event.type === 'show') when = Number(event.data)
    },
    tools: {
      get: () => {
        calls++
        return 'x'.repeat(5000)
      },
    },
  })
  expect(await run.turn()).toMatchObject([{ id: '101', line: 6 }])
  const saved = await run.save()
  run.stop()
  expect(calls).toBe(100)
  const child = Bun.spawn(
    [
      process.execPath,
      '-e',
      `
    import { openFile } from './src/index.ts'
    const { text, saved, clock } = await Bun.stdin.json()
    const events = []
    const file = await openFile(text, clock)
    const run = file.start(100, {
      saved, tools: { added: () => 0, get: (n, { id }) => [n, id] },
      on: e => {
        events.push([e.type, e.id])
        if (e.type === 'ask') run.answer(e.id)
      },
    })
    console.log(JSON.stringify({ value: await run.result, events }))
  `,
    ],
    { stdin: new Blob([JSON.stringify({ text, saved, clock })]), stdout: 'pipe', stderr: 'inherit' },
  )
  const { value, events } = await new Response(child.stdout).json()
  expect(await child.exited).toBe(0)
  expect(value).toEqual([when, expect.any(Number), 500_000, [100, '102']])
  expect(value[1]).toBeGreaterThan(when)
  expect(events).toEqual([
    ['ask', '101'],
    ['done', '101'],
    ['show', 'show-1'],
    ['show', 'show-3'],
    ['call', '102'],
    ['done', '102'],
  ])
})

test('saving twice leaves the live tool alone, and a fresh run calls it with the same id', async () => {
  const code = codeOf("return await Promise.all([ask('A?'), tools.slow(3), ask('B?')])", clock)
  const ids: string[] = []
  const signals: Signal[] = []
  const slow: Tool = (_, { id, signal }) => {
    ids.push(id)
    signals.push(signal)
    return ids.length === 1 ? pending.promise : 5
  }
  const pending = Promise.withResolvers<number>()
  const opened = Promise.withResolvers<void>()
  const run = code.start({
    tools: { slow },
    on: (e) => {
      if (e.id === '3') opened.resolve()
    },
  })
  await opened.promise
  await run.save()
  run.answer('1')
  const saved = await run.save()
  expect(signals[0]?.aborted).toBe(false)
  const events: RunEvent[] = []
  const next = code.start({ tools: { slow }, saved, on: (e) => events.push(e) })
  expect(await next.turn()).toMatchObject([{ id: '3' }])
  expect(events.map((e) => e.id)).toEqual(['2', '3', '2'])
  expect(ids).toEqual(['2', '2'])
  next.decline('3')
  expect(await next.result).toEqual([{}, 5, null])
  expect(signals[1]?.aborted).toBe(true)
  pending.resolve(4)
  run.answer('3')
  expect(await run.result).toEqual([{}, 4, {}])
  expect(signals[0]?.aborted).toBe(true)
})

test('the function is running after two restores, with its own lines and logs', async () => {
  const file = await openFile(
    `export default async () => {
    console.log('before')
    await ask('A?')
    await ask('B?')
    throw new Error('after')
  }`,
    clock,
  )
  const first = file.start(null)
  await first.turn()
  const second = file.start(null, { saved: await first.save() })
  first.stop()
  await second.turn()
  second.answer('1')
  expect(await second.turn()).toMatchObject([{ id: '2', line: 4 }])
  const third = file.start(null, { saved: await second.save() })
  second.stop()
  await third.turn()
  third.answer('2')
  await expect(third.result).rejects.toMatchObject({ message: 'after', line: 5, logs: ['before'] })
})

test('a clock leaves the interpreter as it is, and a host can do without the guard', async () => {
  const text = `const words = new RegExp('a+b'); return [words.test('aab'), typeof Buffer, typeof require('crypto').randomUUID()]`
  const own = codeOf(text, { ...clock, foreign: false }).start()
  expect(await own.result).toEqual([true, 'function', 'string'])
  expect(() => codeOf(text, clock).start()).toThrow('there is no RegExp here')
  await warmup()
})

test('a different file, broken bytes and a different build', async () => {
  const code = codeOf("return await ask('A?')", clock)
  const first = code.start()
  await first.turn()
  const saved = await first.save()
  first.stop()
  if (saved.version !== 1) throw new Error('expected a state')
  const other = codeOf("return await ask('B?')", clock)
  await expect(other.start({ saved }).result).rejects.toThrow('another file')
  // The same text with something else around it, as after an update of this package.
  const around = codeOf("return await ask('A?')", { ...clock, before: 'const extra = 1;' })
  await expect(around.start({ saved }).result).rejects.toMatchObject({ kind: 'outdated' })
  await expect(code.start({ saved: { ...saved, state: 'bad' } }).result).rejects.toThrow(CodeError)
  const state = JSON.parse(new TextDecoder().decode(Uint8Array.fromBase64(saved.state)))
  state.header.build = 'another'
  const old = { ...saved, state: new TextEncoder().encode(JSON.stringify(state)).toBase64() }
  await expect(code.start({ saved: old }).result).rejects.toMatchObject({
    kind: 'outdated',
    message: expect.stringContaining('start it again'),
  })
})

test('waiting outlasts the timeout, including a save while put away', async () => {
  const options = { ...clock, timeout: 120 }
  const code = codeOf("await tools.slow(); await ask('A?'); return 42", options)
  const run = code.start({ tools: { slow: () => Bun.sleep(200) } })
  await run.turn()
  await Bun.sleep(200)
  const next = code.start({ tools: { slow: () => 0 }, saved: await run.save() })
  run.stop()
  await next.turn()
  next.answer('2')
  expect(await next.result).toBe(42)
})

test('a computing branch waits with an open call, then has a full stretch again', async () => {
  const shown: unknown[] = []
  const options = { ...clock, timeout: 150 }
  const run = codeOf(
    `const answer = ask('Go?')
    const until = Date.now() + 250
    while (Date.now() < until) {}
    show('ready')
    return await answer`,
    options,
  ).start({
    on: (e) => {
      if (e.type === 'show') shown.push(e.data)
    },
  })
  await run.turn()
  await Bun.sleep(320)
  expect(shown).toEqual([])
  run.answer('1')
  expect(await run.result).toEqual({})
  expect(shown).toEqual(['ready'])

  const loop = codeOf('await tools.fast(); while (true) {}', options).start({ tools: { fast: () => 1 } })
  await expect(loop.result).rejects.toMatchObject({ kind: 'endless' })
})

test('the first question can come late in a stretch', async () => {
  const run = codeOf("await pause(); return await ask('Go?')", { ...clock, timeout: 400 }).start({
    functions: { pause: () => Bun.sleep(340) },
  })
  expect(await run.turn()).toMatchObject([{ id: '1' }])
  await Bun.sleep(150)
  run.answer('1')
  expect(await run.result).toEqual({})
})

test('save retries a busy host function and the live run continues before its timeout', async () => {
  const started = Promise.withResolvers<void>()
  const code = codeOf("const p = ask('A?'); await pause(); show('ready'); return await p", clock)
  const shown = Promise.withResolvers<void>()
  const run = code.start({
    functions: {
      pause: () => {
        started.resolve()
        return Bun.sleep(60)
      },
    },
    on: (e) => {
      if (e.type === 'show') shown.resolve()
    },
  })
  await started.promise
  await run.save()
  await shown.promise
  run.answer('1')
  expect(await run.result).toEqual({})
})

test('a bare program can replay version 0 with data, functions and confirmations', async () => {
  const saved: SavedRun = { version: 0, calls: [{ id: '1', name: 'price', input: 6, value: 7 }] }
  const code = codeOf('show(size); return await tools.pay(await tools.price(twice(size)))', limits)
  let signal: Signal | undefined
  const run = code.start({
    saved,
    data: { size: 3 },
    functions: { twice: (n: number) => 2 * n },
    confirm: () => true,
    tools: {
      price: () => 0,
      pay: (input, call) => {
        signal = call.signal
        return [input, call.id]
      },
    },
  })
  expect(await run.turn()).toMatchObject([{ id: '2', waits: true }])
  run.answer('2')
  expect(await run.result).toEqual([7, '2'])
  expect(signal?.aborted).toBe(true)
  const time = codeOf('return Date.now()', limits)
  await expect(time.start().result).rejects.toThrow('no clock')
  expect((await time({})).value).toBeNumber()
})

test('both runs keep the order of answers that arrive during save', async () => {
  const code = codeOf("return await Promise.race([ask('A?').then(() => 'a'), ask('B?').then(() => 'b')])", clock)
  const run = code.start()
  await run.turn()
  const saving = run.save()
  run.answer('2')
  run.answer('1')
  const next = code.start({ saved: await saving })
  expect(await run.result).toBe('b')
  expect(await next.result).toBe('b')
})

test('tool signals end on failure and stop, including while suspended', async () => {
  for (const stop of [false, true]) {
    const started = Promise.withResolvers<Signal>()
    const code = codeOf(stop ? 'await tools.work()' : 'tools.work(); throw new Error("failed")', clock)
    const run = code.start({
      tools: {
        work: (_, { signal }) => {
          started.resolve(signal)
          return new Promise(() => {})
        },
      },
    })
    const signal = await started.promise
    if (stop) {
      await run.save()
      run.stop()
    }
    await expect(run.result).rejects.toThrow(stop ? 'stopped' : 'failed')
    expect(signal.aborted).toBe(true)
  }
})

test('saved tool names stay, their implementations can change, and a missing tool fails inside the program', async () => {
  for (const options of [limits, clock]) {
    const code = codeOf(
      `console.log('before')
      await ask('Go?')
      console.log('after')
      try { await tools.git['log.short']() }
      catch (error) { return [Object.keys(tools), await tools.git.read(), error.message] }`,
      options,
    )
    const first = code.start({ tools: { git: { 'log.short': () => 1, read: () => 'old' }, last: () => 2 } })
    await first.turn()
    const saved = await first.save()
    first.stop()
    const logs: (readonly string[])[] = []
    const next = code.start({
      saved,
      tools: { added: () => 0, last: () => 3, git: { read: () => 'new' } },
      log: (lines) => logs.push(lines),
    })
    await next.turn()
    next.answer('1')
    expect(await next.result).toEqual([
      ['git', 'last'],
      'new',
      expect.stringContaining('tools.git.log.short is no longer available'),
    ])
    expect(logs).toEqual([['before', 'after']])
  }
})

test('the wrong kind of save says how to open it', async () => {
  const text = "return await ask('A?')"
  const plain = codeOf(text, limits)
  const timed = codeOf(text, clock)
  const run = timed.start()
  await run.turn()
  const saved = await run.save()
  run.stop()
  expect(() => plain.start({ saved })).toThrow('saved with a clock: set clock: true')
  expect(() => timed.start({ saved: { version: 0, calls: [] } })).toThrow('saved without a clock: omit clock')
})

test('with tools only, ask and show are free for the program and for a tool', async () => {
  for (const options of [limits, clock]) {
    const quiet = { ...options, talk: false as const }
    const own = codeOf('const ask = 1; const show = 2; return ask + show + (await tools.ask({ n: 3 }))', quiet)
    expect(await own.start({ tools: { ask: (input) => (input as { n: number }).n } }).result).toBe(6)
    await expect(codeOf("await ask('Go?')", quiet).start().result).rejects.toThrow("Unknown identifier 'ask'")

    const work = Promise.withResolvers<number>()
    const begun = Promise.withResolvers<void>()
    const code = codeOf('return 1 + (await tools.ask({ n: 3 }))', quiet)
    const first = code.start({ tools: { ask: () => (begun.resolve(), work.promise) } })
    await begun.promise
    const saved = JSON.parse(JSON.stringify(await first.save())) as SavedRun
    first.stop()
    expect(await code.start({ saved, tools: { ask: () => 4 } }).result).toBe(5)
  }
})

test('saved and stopped in one step, the program does nothing more here', async () => {
  for (const options of [limits, clock])
    for (const spin of [0, 1000, 10_000, 100_000]) {
      const text = `const p = tools.wait(); let n = 0; await tools.quick(); for (let i = 0; i < ${spin}; i++) n++
        await tools.next(n); return await p`
      let here = 0
      let saving = 0
      const code = codeOf(text, { ...options, timeout: 5000 })
      const saved = Promise.withResolvers<SavedRun>()
      const quick = () => void setImmediate(() => ((saving = here), saved.resolve(run.save({ stop: true }))))
      const run = code.start({ tools: { wait: () => new Promise(() => {}), quick, next: () => void here++ } })
      const state = JSON.parse(JSON.stringify(await saved.promise)) as SavedRun
      await expect(run.result).rejects.toThrow('stopped')
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(here).toBe(saving)
      const next = code.start({ saved: state, tools: { wait: () => 'done', quick, next: () => null } })
      expect(await next.result).toBe('done')
    }
  const over = codeOf('return 1', clock).start()
  await over.result
  await expect(over.save({ stop: true })).rejects.toThrow('the run is over')
})
