/**
 * Code of somebody else: JavaScript or TypeScript that reaches nothing but the functions it is given.
 *
 * This is the only file that knows the interpreter (psychoscript), and nothing of it is in the types: another one can take
 * its place without anybody who uses this package having to change.
 */
import { fromBytes, Host, Runtime, type Snapshot, SnapshotError, toBytes } from 'psychoscript'
import { guard, slowLiteral, tooSlow } from './regexes.js'

/** An error the code can catch, and else whoever wrote it reads. */
export const fail = (message: string): Error => Host.fail('Refused', message)

/** For a process that runs many programs: once, before the first. In Bun later ones get slower without it. Takes some 35 ms. */
export const warmup = (): Promise<void> => Runtime.warmup()

const LATER = Symbol('later')
/** Answers when it can: the program gets a promise at once. */
export interface Later {
  readonly [LATER]: {
    inFlight?: Set<string>
    next: () => string
    call: (id: string, ...given: never[]) => Promise<unknown>
  }
}
export const later = (method: Later[typeof LATER]): Later => ({ [LATER]: method })

const LAZY = Symbol('lazy')
/** A field that is worked out when a program reads it, and not before. */
export interface Lazy {
  readonly [LAZY]: () => unknown
}
export const lazy = (read: () => unknown): Lazy => ({ [LAZY]: read })

const BEFORE = Symbol('before')
/** The program waits for the host to get ready, even for a call without `await`. */
export interface Prepared {
  readonly [BEFORE]: (call: { args: readonly unknown[]; signal: Signal }) => void | Promise<void>
  readonly call: (...given: never[]) => unknown
}
export const prepared = (call: Prepared['call'], before: Prepared[typeof BEFORE]): Prepared => ({
  call,
  [BEFORE]: before,
})

/**
 * What a program may call, by name: functions, and objects of them (`house.add(…)`). A function gets copies of plain data,
 * and gives plain data back. An async function gives a promise. What it throws the program can catch; with `fail` it reads as written.
 *
 * Give every parameter a type: without one TypeScript takes it for `never`, and then it goes in anywhere unchecked. What comes
 * is whatever the program wrote, so that is `unknown` unless the function checks it some other way.
 */
export interface Functions {
  readonly [name: string]:
    | ((...given: never[]) => unknown)
    | Lazy
    | Later
    | Prepared
    | Functions
    | string
    | number
    | boolean
    | null
}
/** What one run has beside the language itself. */
export interface Given {
  functions?: Functions
  /** Plain data, as globals by these names. */
  data?: Readonly<Record<string, unknown>>
}

/** The name on the wrapper is data: even a page made small says the same. */
function called(name: string, call: (...given: never[]) => unknown, before?: () => void) {
  const run = (given: readonly unknown[]) => {
    before?.()
    return call(...(given as never[]))
  }
  return Object.defineProperty(run, 'name', { value: name })
}

/** A check on a name goes for all the functions and getters under it. */
const globalsFor = (functions: Functions, check?: (name: string) => void): Runtime.Globals =>
  Object.fromEntries(
    Object.entries(functions).map(([name, one]) => {
      const before = check && (() => check(name))
      if (typeof one === 'function') return [name, Host.fn(called(name, one, before))]
      if (typeof one !== 'object' || one === null) return [name, one]
      if (LATER in one) {
        const { next, call, inFlight } = one[LATER]
        // The interpreter keeps the id with the call. Only wait runs again on resume.
        return [
          name,
          Host.durableFn({
            start: () => {
              before?.()
              return next()
            },
            wait: (id, { args, suspending }) => {
              const reply = call(id, ...(args as never[]))
              if (inFlight) {
                // Once suspension begins, even a reply that beats the abort still belongs to the next stretch.
                inFlight.add(id)
                const delivered = () => {
                  if (!suspending()) inFlight.delete(id)
                }
                void reply.then(delivered, delivered)
              }
              return reply
            },
            cancel: () => {},
          }),
        ]
      }
      if (LAZY in one) {
        const read = () => {
          before?.()
          return one[LAZY]()
        }
        return [name, Host.getter(read)]
      }
      if (BEFORE in one) {
        const fn = Host.fn(called(name, one.call))
        return [
          name,
          Host.observe(fn, {
            before: ({ args, signal }) => {
              before?.()
              return one[BEFORE]({ args, signal })
            },
          }),
        ]
      }
      return [name, globalsFor(one, before)]
    }),
  )

/** Why code can't be read, or came to no end. */
export class CodeError extends Error {
  constructor(
    message: string,
    /** Of the text as it was written. */
    readonly line: number | undefined,
    /** `read`: it never ran; `endless`: it didn't stop by itself, and run again it would take as long. */
    readonly kind: 'read' | 'run' | 'endless' | 'outdated',
    readonly logs: string[] = [],
    /** Where exactly, for what can't be read. */
    readonly at?: { line: number; column: number },
  ) {
    super(message)
  }
}

/** Only a helper with this very name may give way to the file. */
export class NameTaken extends CodeError {
  constructor(
    readonly twice: string,
    line: number | undefined,
  ) {
    super(`${twice} is there already: take another name.`, line, 'run')
  }
}

export interface CodeOptions {
  /** For start only. A plain call always has the interpreter's clock. */
  clock?: true
  /** For start only. `false`: the program has its tools, but no `ask` or `show`. These names are free for it and for a tool. */
  talk?: false
  /** Milliseconds for one run. */
  timeout: number
  /** Bytes of what one run gives back and logs; the rest is cut. */
  most: number
  /** It may come from anywhere: no regular expression that could take forever. `start` takes that for granted unless this is false. */
  foreign?: boolean
  /** Types may be in it: they are left out. */
  typescript?: boolean
  /** What runs before it: one line, so that its own lines keep their numbers. */
  before?: string
  after?: string
}

export interface Run {
  value: unknown
  /** `value` is only the first part of its JSON. What is cut from the logs says so itself. */
  cut?: true
  logs: string[]
}
/** An `AbortSignal`, written out: who has neither the types of a page nor those of Node knows none. */
export interface Signal {
  readonly aborted: boolean
  throwIfAborted(): void
}
export interface RunOptions {
  /** Milliseconds; without it those of the code. */
  timeout?: number
  signal?: Signal
}
/** Not `randomUUID`: a page that comes neither by https nor from localhost hasn't got that. */
export const randomName = () =>
  [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) ?? '').length

/** What goes through a whole text: so deep in each other nothing is that somebody has written. */
function deep<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (error instanceof RangeError) throw new CodeError('it is nested too deeply', undefined, 'read')
    throw error
  }
}

/** Finds what of a text can't be read, first of all; nothing when all of it can. */
export function reader(typescript: boolean): (source: string) => CodeError | undefined {
  const { compile } = Runtime.make({ typescript })
  return (source) => {
    const read = deep(() => compile(source))
    return read.ok ? undefined : errorOf(read.error, { before: 0, lines: Infinity }, 'read')
  }
}

/** The names a text takes from elsewhere; none when it can't be read. */
export const globalsOf = (source: string): readonly string[] => {
  const found = deep(() => Runtime.make({ typescript: true }).compile(source))
  return found.ok ? found.value.globals : []
}

/** Every text in what a program is made of: names, texts, the types of its nodes, and what is true of them, such as `async`. */
function wordsOf(ast: unknown): ReadonlySet<string> {
  const words = new Set<string>()
  const open = [ast]
  while (open.length) {
    for (const [key, value] of Object.entries(open.pop() ?? {})) {
      if (value === true) words.add(key)
      else if (typeof value === 'string') words.add(value)
      else if (typeof value === 'object') open.push(value)
    }
  }
  return words
}

interface Node {
  type: string
  loc?: { start: { line: number } }
  body?: Node[]
  declarations?: { id: { name?: string }; init?: Node }[]
  properties?: (Node & { key?: { name?: string; value?: unknown } })[]
}

/** The line a constant of the file begins at, or one of its fields where the text has that; none when it can't be found. */
function lineOf(ast: unknown, name: string, field?: string): number | undefined {
  const statements = (ast as Node).body ?? []
  const all = statements.flatMap((node) => (node.declarations ?? []).map((one) => ({ node, ...one })))
  const found = all.find(({ id }) => id.name === name)
  const at = found?.init?.properties?.find(({ key }) => field !== undefined && (key?.name ?? key?.value) === field)
  return (at ?? found?.node)?.loc?.start.line
}

const NO_REGEXP = 'there is no RegExp here: write the expression between slashes'

/** A file also needs the names and lines of the text by itself. */
export function compiled(source: string, options: CodeOptions, clock?: Clock) {
  const { timeout, most, foreign = false, typescript = false, after = '' } = options
  // A name that no code can know beforehand: it could put something else in its place.
  const check = `check_${clock?.data.secret ?? randomName()}`
  const checks = {
    // In the place of the one that makes expressions, also for require and import.
    RegExp: Host.fn(() => {
      throw fail(NO_REGEXP)
    }),
    [check]: Host.fn(([regex, flags, length]) => {
      const problem = tooSlow(regex, flags, length)
      if (problem) throw fail(problem)
    }),
  }
  const runtime = (globals: Runtime.Globals, timeoutMs = timeout) =>
    Runtime.make({
      limits: { timeoutMs: Math.max(1, Math.ceil(timeoutMs)), maxOutputBytes: most },
      translate: { functions: 'drop', promises: 'await' },
      globals: () => (foreign ? { ...globals, ...checks } : globals),
      typescript,
    })
  const { compile } = runtime({})
  const lines = source.split('\n').length
  // What can't be read is told without what stands before it.
  const read = deep(() => compile(source))
  if (!read.ok) throw errorOf(read.error, { before: 0, lines }, 'read')
  if (foreign) {
    const slow = deep(() => slowLiteral(read.value.ast))
    if (slow) throw new CodeError(slow.problem, slow.line, 'read')
    if (read.value.globals.includes('RegExp')) throw new CodeError(NO_REGEXP, undefined, 'read')
  }
  const before = (foreign ? guard(check) : '') + (options.before ?? '')
  const around = { before: before.length, lines }
  const whole = deep(() => compile(`${before}${source}${after && `\n;${after}`}`))
  if (!whole.ok) {
    // Alone it could be read, so it has a name that is there already.
    const problem = errorOf(whole.error, around, 'run')
    const name = /'([^']+)' has already/.exec(whole.error.message)?.[1]
    if (name) throw new NameTaken(name, problem.line)
    throw problem
  }
  const code = async (
    { functions = {}, data = {} }: Given,
    options: RunOptions = {},
    checkCall?: (name: string) => void,
  ): Promise<Run> => {
    const { timeout: milliseconds, signal } = options
    const run = runtime({ ...data, ...globalsFor(functions, checkCall) }, milliseconds)
    const result = clock
      ? await executeClock(clock, run, whole.value, source, signal as AbortSignal, milliseconds ?? timeout)
      : await run.execute(whole.value, {
          runId: randomName(),
          ...(signal && { signal: signal as AbortSignal }),
        })
    const logs = [...(result.logs ?? [])]
    if (result.ok) {
      // It says so too when only logs were cut; what is left of a value is longer than allowed by the note at its end.
      const cut = result.truncated && bytesOf(result.value) > most
      return { value: result.value, logs, ...(cut && { cut }) }
    }
    throw errorOf(result.error, around, result.error.kind === 'TimeoutExceeded' ? 'endless' : 'run', logs)
  }
  return Object.assign(code, {
    lineIn: (stack: string) => lineIn(stack, around),
    lineOf: (name: string, field?: string) => lineOf(read.value.ast, name, field),
    globals: () => read.value.globals,
    words: () => wordsOf(read.value.ast),
  })
}

interface Around {
  /** Letters that stand before the code, on its first line. */
  before: number
  /** Its own lines. */
  lines: number
}

/** The first line of a stack that is one of the code itself. */
function lineIn(stack: string, { before, lines }: Around, otherwise?: number): number | undefined {
  const own = [...stack.matchAll(/\n\s+at .*<program>:(\d+):(\d+)\)?$/gm)].find(
    ([, line, column]) => Number(line) > 1 || Number(column) > before,
  )
  const line = Number(own?.[1] ?? otherwise)
  return line <= lines ? line : undefined
}

/** With the line in the code itself, not in what stands before or after it. */
function errorOf(
  { message, location }: { message: string; location?: { line: number; column: number } | undefined },
  around: Around,
  kind: CodeError['kind'],
  logs?: string[],
): CodeError {
  const isOwn = location && (location.line > 1 || location.column > around.before)
  const line = lineIn(message, around, isOwn ? location.line : undefined)
  const text = message.replace(/\n\s+at .*$/gm, '').replace(/^Error: /, '')
  return new CodeError(text, line, kind, logs, kind === 'read' ? location : undefined)
}

/** What the host closures know, beside the interpreter's own state. */
interface Position {
  secret: string
  running: boolean
  count: number
  shown: number
}

export interface SavedClock extends Position {
  state: string
}

export const broken = () => new CodeError('the saved run is broken: start it again without saved', undefined, 'run')
const outdated = () =>
  new CodeError('the host has changed since this run was saved: start it again without saved', undefined, 'outdated')
const ended = () => new CodeError('the run is over: save it while it is waiting', undefined, 'run')

// Node 24.0 lacks the typed-array base64 methods. Keep each argument list short.
function encoded(state: Snapshot): string {
  const bytes = toBytes(state)
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}

function readState(state: string): Snapshot {
  try {
    return fromBytes(Uint8Array.from(atob(state), (letter) => letter.charCodeAt(0))) as Snapshot
  } catch {
    throw broken()
  }
}

/** One live run. A suspend, whether for save or for a long wait, never ends the host's calls. */
export class Clock {
  readonly data: Position
  readonly initial?: string
  readonly inFlight = new Set<string>()
  readonly waiting = new Set<string>()
  onResume?: (pending: readonly string[]) => void
  wake?: () => void
  arm?: () => void
  /** The run goes on elsewhere: from its next suspend on nothing of it runs here. */
  leaving = false
  capture?: () => Promise<{ saved: SavedClock; pending: readonly string[] }>

  constructor(saved?: SavedClock) {
    if (saved) {
      const { state, secret, running, count, shown } = saved
      if (
        typeof state !== 'string' ||
        typeof secret !== 'string' ||
        !/^[a-f0-9]{32}$/.test(secret) ||
        typeof running !== 'boolean' ||
        !Number.isSafeInteger(count) ||
        count < 0 ||
        !Number.isSafeInteger(shown) ||
        shown < 0
      )
        throw broken()
      this.initial = state
      this.data = { secret, running, count, shown }
    } else this.data = { secret: randomName(), running: false, count: 0, shown: 0 }
  }

  open(id: string) {
    this.waiting.add(id)
    this.arm?.()
  }

  finish(id: string) {
    this.waiting.delete(id)
    this.wake?.()
  }

  /** The whole program waits for the next answer or stop, even if another branch was computing. */
  async wait(signal: AbortSignal) {
    signal.throwIfAborted()
    const { promise, resolve } = Promise.withResolvers<void>()
    const resume = () => resolve()
    this.wake = resume
    signal.addEventListener('abort', resume, { once: true })
    await promise
    signal.removeEventListener('abort', resume)
    this.wake = undefined
  }

  async save(leave = false) {
    if (!this.capture) throw ended()
    this.leaving ||= leave
    try {
      return await this.capture()
    } catch (error) {
      if (leave) {
        this.leaving = false
        this.wake?.()
      }
      if (error instanceof Runtime.SuspendError)
        throw new CodeError(`${error.message} Wait for host functions to finish and save again.`, undefined, 'run')
      throw error
    }
  }
}

/** An ordinary host function can block a suspend until it answers. The interpreter still limits that wait. */
async function suspend(program: Runtime.Program) {
  while (true) {
    try {
      return await program.suspend()
    } catch (error) {
      if (!(error instanceof Runtime.SuspendError) || !error.running.length) throw error
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
}

async function executeClock(
  clock: Clock,
  runtime: Runtime.Runtime,
  code: Runtime.Script,
  /** Without what we put around it. */
  own: string,
  signal: AbortSignal,
  timeout: number,
): Promise<Runtime.Result> {
  let state = clock.initial === undefined ? undefined : readState(clock.initial)
  if (clock.initial !== undefined) {
    const source = state?.header?.sources?.[0]?.code
    if (typeof source !== 'string') throw broken()
    if (!source.includes(own))
      throw new CodeError('the saved run belongs to another file: use its own text or start again', undefined, 'run')
    // The same file, but what stands around it is from another version of this package, or the host has other options.
    if (source !== code.code) throw outdated()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    while (true) {
      signal.throwIfAborted()
      const program = state ? runtime.resume(state) : runtime.program(code, { runId: randomName() })
      // Only a stretch that had a call gets extra time. Arm once, also for a call still open on resume.
      const limit = state?.header.limits?.timeoutMs ?? timeout
      const at = performance.now() + 0.8 * limit
      let putAway = false
      const pause = () => {
        putAway = true
        void suspend(program).catch(() => {
          // A state that cannot be saved still has the interpreter's own timeout.
        })
      }
      clock.arm = () => {
        clock.arm = undefined
        const left = at - performance.now()
        if (left > 0) timer = setTimeout(pause, left)
        else pause()
      }
      if (clock.waiting.size) clock.arm()
      const step = program.run({ signal }).then((result) => {
        if (result.ok !== 'suspended') return result
        const { header } = result.state
        const pending = [...clock.inFlight]
        clock.inFlight.clear()
        const next = { ...result.state, header: { ...header, budget: { activeMs: 0 } } }
        const data = { ...clock.data }
        return { next, pending, save: () => ({ saved: { ...data, state: encoded(next) }, pending }) }
      })
      clock.capture = async () => {
        await suspend(program)
        const out = await step
        if (!('save' in out)) throw ended()
        return out.save()
      }
      const out = await step
      clearTimeout(timer)
      timer = undefined
      clock.arm = undefined
      if (!('next' in out)) return out
      state = out.next
      clock.capture = async () => out.save()
      // An answer in flight at suspension must reach the VM before we wait for another one.
      if (putAway && clock.waiting.size && out.pending.every((id) => clock.waiting.has(id))) await clock.wait(signal)
      while (clock.leaving) await clock.wait(signal)
      clock.onResume?.(out.pending)
    }
  } catch (error) {
    if (!(error instanceof SnapshotError)) throw error
    if (/another psychoscript build|other bytecode|format .* is not/.test(error.message)) throw outdated()
    throw broken()
  } finally {
    clearTimeout(timer)
    clock.arm = undefined
    clock.capture = undefined
  }
}
