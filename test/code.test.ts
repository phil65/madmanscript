import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { codeOf, fail, type Functions, lazy, prepared, type Signal } from '../src/index.js'

const LIMITS = { timeout: 1000, most: 10_000 }
const run = (source: string, functions: Functions, data?: Record<string, unknown>) =>
  codeOf(source, LIMITS)({ functions, data })

describe('a program without a file', () => {
  test('calls functions, also in objects, and reads what is worked out only then', async () => {
    let reads = 0
    const functions: Functions = {
      twice: (n: number) => n * 2,
      house: { floors: lazy(() => ++reads), name: 'Home', walls: { add: (id: string) => `wall ${id}` } },
    }
    const { value, logs } = await run(
      'console.log("hello")\nreturn [twice(size), house.name, house.walls.add("a")]',
      functions,
      { size: 4 },
    )
    expect({ value, logs, reads }).toEqual({ value: [8, 'Home', 'wall a'], logs: ['hello'], reads: 0 })
    expect((await run('return house.floors', functions)).value).toBe(1)
  })

  test('gets what a function throws, with the line of the call', async () => {
    const functions = {
      stop: () => {
        throw fail('not today')
      },
    }
    expect((await run('try { stop() } catch (error) { return error.message }', functions)).value).toBe('not today')
    await expect(run('const a = 1\nstop()', functions)).rejects.toMatchObject({ line: 2, kind: 'run' })
    const bad = () => {
      throw new Error('bad wall')
    }
    expect((await run('try { bad() } catch (e) { return e.message }', { bad })).value).toBe('bad wall')
    await expect(run('\nbad()', { bad })).rejects.toMatchObject({ message: 'bad wall', line: 2 })
  })

  test('tells the first line apart from what the host put before it', async () => {
    const first = (before: string) => codeOf('missing()', { ...LIMITS, before })({})
    await expect(first('missing();')).rejects.toMatchObject({ line: undefined })
    await expect(first('const x = 1;')).rejects.toMatchObject({ line: 1 })
  })

  test('waits for preparations without await, and gets a promise from an async function', async () => {
    let ready = ''
    const build = prepared(
      (id: string) => ({ id, ready }),
      async ({ args: [id], signal }) => {
        await Promise.resolve()
        signal.throwIfAborted()
        if (!id) throw fail('give a room')
        ready = String(id)
      },
    )
    const functions = { house: { build, read: async (id: string) => ({ id }) } }
    const text = 'const p = house.read("b"); return [house.build("a"), typeof p.then, (await p).id, house.build.name]'
    expect((await run(text, functions)).value).toEqual([{ id: 'a', ready: 'a' }, 'function', 'b', 'build'])
    await expect(run('\nhouse.build()', functions)).rejects.toMatchObject({ message: 'give a room', line: 2 })
  })

  test('stops a preparation with the run', async () => {
    const stop = new AbortController()
    const started = Promise.withResolvers<Signal>()
    const build = prepared(
      () => 1,
      ({ signal }) => {
        started.resolve(signal)
        return new Promise<void>(() => {})
      },
    )
    const result = codeOf('build()', LIMITS)({ functions: { build } }, { signal: stop.signal })
    const signal = await started.promise
    stop.abort()
    await expect(result).rejects.toThrow()
    expect(signal.aborted).toBe(true)
  })

  test('changes nothing of the host', async () => {
    const list = [1]
    await run('list.push(2)\nkeep(list)', { keep: (given: number[]) => given.push(3) }, { list })
    expect(list).toEqual([1])
  })
})

test('only one file knows the interpreter', () => {
  const folder = join(import.meta.dir, '../src')
  const knowing = readdirSync(folder).filter((name) =>
    readFileSync(join(folder, name), 'utf8').includes("'psychoscript'"),
  )
  expect(knowing).toEqual(['code.ts'])
})

test('only its own entry loads the graph', () => {
  const text = (name: string) => readFileSync(join(import.meta.dir, '../src', name), 'utf8')
  for (const name of readdirSync(join(import.meta.dir, '../src')))
    if (!['graph.ts', 'flow.ts'].includes(name))
      expect([name, /\.\/(graph|flow|jobs|store|fits)\.js/.test(text(name))]).toEqual([name, false])
})

test('options and pictures come without the interpreter', () => {
  const transpiler = new Bun.Transpiler({ loader: 'ts' })
  const loaded = (name: string): string[] =>
    transpiler
      .scanImports(readFileSync(join(import.meta.dir, '../src', name), 'utf8'))
      .flatMap(({ path }) => (path.startsWith('./') ? loaded(path.replace(/\.js$/, '.ts')) : [path]))
  expect(loaded('declared.ts')).toEqual([])
  expect(loaded('pictures.ts')).toEqual([])
  expect(loaded('canvas.ts')).toEqual([])

  expect(loaded('a2ui.ts')).toEqual([])
  expect(loaded('index.ts')).toContain('psychoscript')
})
