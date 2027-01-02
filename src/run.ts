/**
 * A program that talks while it runs: it shows something, asks something, calls tools that take their time. Whoever is in
 * front of it gets plain events and answers by their `id`: a page, a terminal, an MCP client, an agent.
 *
 * Repeatable programs run again with the answers they had. With a clock, only the interpreter's saved state will do.
 */
import {
  broken,
  Clock,
  CodeError,
  type CodeOptions,
  compiled,
  fail,
  type Functions,
  type Given,
  later,
  randomName,
  type Run as Result,
  type RunOptions,
  type SavedClock,
  type Signal,
} from './code.js'
import {
  type Answer,
  answerFor,
  type AnswerFault,
  askSchemaOf,
  type AskSchema,
  type Fields,
  wrongFields,
} from './fields.js'
import { bare, extended, type GeneratorOptions, type Talk } from './generator.js'
import type { Picture, Pictures, SheetOptions } from './pictures.js'
import { isRecord } from './words.js'

/** What takes its time or has an effect: called with one input, as MCP tools are. Both are plain data. */
export type Tool = (input: never, call: { id: string; signal: Signal; pictures?: Pictures }) => unknown
/** By name, also in groups: `tools.github.list_issues(…)`. */
export interface Tools {
  readonly [name: string]: Tool | Tools
}

/** A surface of the program's own, for a host that can draw A2UI: its components, `root` first. Others leave it. */
export type View = readonly Readonly<Record<string, unknown>>[]

export type RunEvent =
  /** Something to look at. The same `id` again takes the place of what was there: then `update` is set. */
  | { type: 'show'; id: string; data: unknown; view?: View; update?: true; line?: number }
  /** A question; the run waits for `answer(id, …)` or `decline(id)`. */
  | { type: 'ask'; id: string; message: string; fields: Fields; schema: AskSchema; view?: View; line?: number }
  /** A tool is called. With `waits` only after `answer(id)`. */
  | { type: 'call'; id: string; name: string; input: unknown; waits?: true; line?: number }
  /** A question or a call is over: nothing more to answer. */
  | ({ type: 'done'; id: string } & Outcome)

type Outcome = { value: unknown } | { error: string } | { declined: true }

type Reply = { id: string; name: string; input: unknown } & Outcome
interface ToolNames {
  readonly [name: string]: true | ToolNames
}
/** Plain JSON for start. Keep the whole value, and only accept one the host can vouch for. */
export type SavedRun = { pictures?: string } & (
  | { version: 0; calls: Reply[]; tools?: ToolNames }
  | ({ version: 1; calls: Reply[]; tools: ToolNames } & SavedClock)
)

export interface StartOptions {
  /** One store per run, kept by the host across saves. Enables await sheet(pictures, options). */
  pictures?: Pictures
  /** What the program can call as `tools.name(input)`. */
  tools?: Tools
  /** Which calls wait until somebody says yes: all of them is going step by step. */
  confirm?: (name: string, input: unknown) => boolean
  on?: (event: RunEvent) => void
  /** The lines written with console, once on success if there are any. */
  log?: (lines: readonly string[]) => void
  /** Go on with this one. It needs the same file, input, options and seed. */
  saved?: SavedRun
}

/** What waits for `answer` or `decline`. */
export type Open = Extract<RunEvent, { type: 'ask' | 'call' }>

export interface Run {
  /** What the function of the file gives back. */
  readonly result: Promise<unknown>
  /**
   * For hosts that take turns, as a chat or MCP does: all that is open once the program does nothing but wait for answers;
   * nothing when it is over. Answer them, then ask again.
   */
  turn(): Promise<Open[]>
  /** Answers a question, or lets a call go on. What is wrong with the answer comes back, and the question stays open. */
  answer(id: string, value?: unknown): AnswerFault[]
  /** No answer: `ask` gives null, a call fails. */
  decline(id: string): void
  /** `stop`: it goes on elsewhere, and nothing of it runs here after what was saved. If it can't be saved, it isn't stopped. */
  save(options?: { stop?: boolean }): Promise<SavedRun>
  stop(): void
}

interface Call {
  id: string
  name: string
  input: unknown
  fields?: Fields
  outcome?: Outcome
  /** How it was told, while somebody has to say something. */
  open?: Open
  /** Set while it waits for a yes. */
  go?: () => void
  settled: Promise<Outcome>
  settle: (outcome: Outcome) => void
}

const ASK = 'ask'
/** Of calls, and of what is shown. */
const MOST = 1000
/** Milliseconds without a further call. */
const SETTLED = 10
const SHOW_LIKE = "show('text') or show({ … }, { view: [ … ] })"

/** Async with an await of their own: only then an error has the line of the call. */
const wrapped = (name: string) => `async (input) => await __call(${JSON.stringify(name)}, input, new Error("").stack)`
/** Keep the same names, grouping and order, including dots inside a name. */
const namesOf = (tools: Tools): ToolNames =>
  Object.fromEntries(
    Object.entries(tools).map(([name, one]) => [name, typeof one === 'function' ? true : namesOf(one)]),
  )

/** The original names make the code. The current host supplies their meanings. */
function written(names: ToolNames, tools: Tools, all: Map<string, Tool>, path = ''): string {
  if (!isRecord(names)) throw broken()
  const fields = Object.entries(names).map(([name, group]) => {
    const own = path + name
    const one = Object.hasOwn(tools, name) ? tools[name] : undefined
    if (group !== true)
      return `${JSON.stringify(name)}: ${written(group, typeof one === 'object' ? one : {}, all, `${own}.`)}`
    if (typeof one === 'function') all.set(own, one)
    return `${JSON.stringify(name)}: ${wrapped(own)}`
  })
  return `{ ${fields.join(', ')} }`
}
const TALK = `const ask = async (message, fields, more) => await __call("${ASK}", { message, fields, view: more?.view }, new Error("").stack); const show = (data, more) => { const id = __show(undefined, data, more?.view, new Error("").stack); return { update: (data) => { __show(id, data, undefined, new Error("").stack) } } };`

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Code that was read once. A plain call keeps the interpreter's own clock, as before. */
export interface Code {
  (given: Given, options?: RunOptions): Promise<Result>
  /** A bare program that can ask, show and call tools. */
  start(options?: StartOptions & Given): Run
  /** Which line of it an Error().stack of the run comes from. */
  lineIn(stack: string): number | undefined
}

export function codeOf(text: string, options: CodeOptions): Code {
  const code = compiled(text, options)
  return Object.assign(code, {
    start: (given: StartOptions & Given = {}) => talking(options, given, (talk) => bare(text, options, given, talk)),
  })
}

export interface Started {
  input: unknown
  roll: (name: string) => number
  settings: Readonly<Record<string, unknown>>
  /** Milliseconds of computing. */
  timeout?: number
}

/** Throws a `CodeError` when the file can't be read. */
export function startRun(
  text: string,
  options: GeneratorOptions,
  { input, roll, settings, timeout }: Started,
  more: StartOptions,
): Run {
  return talking(options, more, (talk) => {
    const generator = extended(text, options, talk)
    return {
      lineIn: generator.lineIn,
      run: (functions, limits) =>
        generator.make(input, roll, { settings, functions, ...limits, log: more.log, timeout }),
    }
  })
}

function talking(
  options: CodeOptions,
  { tools = {}, confirm = () => false, on, saved, pictures }: StartOptions,
  prepare: (talk: Talk) => {
    lineIn(stack: unknown): number | undefined
    run(functions: Functions, limits: RunOptions): Promise<unknown>
  },
): Run {
  if (saved !== undefined && saved?.version !== 0 && saved?.version !== 1) throw broken()
  if (saved?.version === 0 && options.clock)
    throw new CodeError('this run was saved without a clock: omit clock to go on', undefined, 'run')
  if (saved?.version === 1 && !options.clock)
    throw new CodeError('this run was saved with a clock: set clock: true to go on', undefined, 'run')
  const clock = options.clock ? new Clock(saved?.version === 1 ? saved : undefined) : undefined
  const byName = new Map<string, Tool>()
  const names = saved?.tools ?? namesOf(tools)
  const talk = `talk_${clock?.data.secret ?? randomName()}`
  const own = written(names, tools, byName)
  let before =
    options.talk === false
      ? ` const tools = (({ call: __call }) => (${own}))(${talk});`
      : ` const { ask, show, tools } = (({ call: __call, show: __show }) => { ${TALK} return { ask, show, tools: ${own} } })(${talk});`
  // Drawing waits and replays just like a tool, even with a clock.
  const sheet = '<sheet>'
  if (saved?.pictures !== undefined && !pictures)
    throw new CodeError('pictures are missing. Keep Pictures with the save or start again', undefined, 'run')
  if (pictures) {
    if (byName.has(sheet)) throw new CodeError('rename the tool <sheet> to enable pictures', undefined, 'run')
    byName.set(sheet, ({ items, options }: { items: Picture[]; options?: SheetOptions }) =>
      pictures.sheet(items, options),
    )
    before += ` const sheet = ((__call) => async (items, options) => await __call("${sheet}", {items, options}, new Error("").stack))(${talk}.call);`
  }
  /** Without `ask` a tool may have that name. */
  const isQuestion = (name: string) => name === ASK && options.talk !== false
  const { lineIn, run } = prepare({ name: talk, before, clock })
  let identity: string | undefined
  try {
    identity = pictures?.begin(saved?.pictures)
  } catch (error) {
    throw new CodeError((error as Error).message, undefined, 'outdated')
  }
  const kept = () => (pictures ? { pictures: pictures.size ? identity : '' } : {})
  const stopped = new AbortController()
  const calls = new Map<string, Call>()
  const done: Call[] = []
  const told = new Set<string>()

  /** Once each, however often the program runs; and never before the caller has the run in hand. */
  const tell = (key: string, event: RunEvent) => {
    if (told.has(key) || stopped.signal.aborted) return
    told.add(key)
    queueMicrotask(() => on?.(event))
  }
  const checked = (value: unknown, fromProgram = false) => {
    try {
      pictures?.check(value)
    } catch (error) {
      const message = (error as Error).message
      if (fromProgram) throw new CodeError(message, undefined, 'run')
      throw fail(message)
    }
    return value
  }
  const plain = (value: unknown, what: string): unknown => {
    const json = JSON.stringify(value) ?? 'null'
    if (new TextEncoder().encode(json).length > options.most)
      throw fail(`${what} is more than ${options.most / 1000} kB`)
    return checked(JSON.parse(json))
  }
  const finish = (call: Call, outcome: Outcome) => {
    if (call.outcome) return
    call.outcome = outcome
    delete call.go
    delete call.open
    done.push(call)
    tell(`done ${call.id}`, { type: 'done', id: call.id, ...outcome })
    clock?.finish(call.id)
    call.settle(outcome)
  }
  const callOf = (id: string, name: string, given: unknown): Call => {
    const { promise, resolve } = Promise.withResolvers<Outcome>()
    const call = { id, name, input: given, settled: promise, settle: resolve }
    calls.set(id, call)
    return call
  }
  const work = async (call: Call) => {
    try {
      const tool = byName.get(call.name)
      if (!tool)
        throw new Error(`tools.${call.name} is no longer available: ask the host to restore it or use another tool`)
      const value = await tool(call.input as never, {
        id: call.id,
        signal: stopped.signal,
        ...(pictures && { pictures }),
      })
      finish(call, { value: plain(value, `what ${call.name} gives back`) })
    } catch (error) {
      finish(call, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  const history = saved === undefined ? [] : saved.calls
  if (!Array.isArray(history)) throw broken()
  for (const entry of history) {
    if (
      !entry ||
      typeof entry.id !== 'string' ||
      typeof entry.name !== 'string' ||
      !('input' in entry) ||
      !(
        'value' in entry ||
        ('error' in entry && typeof entry.error === 'string') ||
        ('declined' in entry && entry.declined === true)
      )
    )
      throw broken()
    const { id, name, input: given, ...outcome } = entry
    const call = callOf(id, name, given)
    call.outcome = outcome
    call.settle(outcome)
    done.push(call)
  }

  function answers(order: string[], state: { waited: boolean }) {
    // What was told before is told in the same order, each when the program has had time to act on the one before.
    const asked = new Map<string, () => void>()
    const caughtUp = Promise.withResolvers<void>()
    let busy = false
    const goOn = async () => {
      if (busy) return
      busy = true
      while (order.length && asked.has(order[0]!)) {
        asked.get(order.shift()!)!()
        if (clock) await Promise.resolve()
        else await tick()
      }
      busy = false
      if (!order.length) caughtUp.resolve()
    }
    void goOn()

    return async (call: Call): Promise<unknown> => {
      if (order.includes(call.id)) {
        await new Promise<void>((resolve) => {
          asked.set(call.id, resolve)
          void goOn()
        })
      } else {
        state.waited = true
        await call.settled
        await caughtUp.promise
      }
      const outcome = call.outcome!
      if ('value' in outcome) return outcome.value
      if ('error' in outcome) throw fail(outcome.error)
      if (isQuestion(call.name)) return null
      throw fail(`${call.name} was declined`)
    }
  }

  /** What the program can call in one go from its beginning; `waited`: some of that time was not its own. */
  function once() {
    const state = { waited: false }
    const position = clock?.data ?? { count: 0, shown: 0 }
    let answered = answers(
      done.map(({ id }) => id),
      state,
    )
    // The host may have answered several calls while suspended. Only those still awaited by the VM need ordering.
    if (clock)
      clock.onResume = (pending) => {
        const ids = done.filter(({ id }) => pending.includes(id)).map(({ id }) => id)
        answered = answers(ids, state)
      }

    const next = () => {
      if (++position.count > MOST) throw fail(`more than ${MOST} questions and calls`)
      return String(position.count)
    }
    const call = later({
      inFlight: clock?.inFlight,
      next,
      call: async (id, name: string, given: unknown, stack: unknown) => {
        const line = lineIn(stack)
        const from = line !== undefined && { line }
        if (isQuestion(name)) checkQuestion(given)
        const own = plain(given, `what ${name} is given`)
        const known = calls.get(id)
        if (clock && known) return answered(known)
        if (known && (known.name !== name || !same(known.input, own)))
          throw fail(
            `the program goes another way than before: call ${id} was ${known.name}, with another input or file`,
          )
        const one = known ?? callOf(id, name, own)
        clock?.open(id)
        if (isQuestion(name)) {
          const { message, fields = {}, view } = own as { message: string; fields?: Fields; view?: View }
          one.fields = fields
          const question = { message, fields, schema: askSchemaOf(fields), ...(view && { view }) }
          const event: Open = { type: 'ask', id, ...question, ...from }
          if (!one.outcome) one.open = event
          tell(`call ${id}`, event)
        } else {
          const waits =
            !one.outcome && !known && byName.has(name) && !(pictures && name === sheet) && confirm(name, own)
          const event: Open = { type: 'call', id, name, input: own, ...(waits && { waits }), ...from }
          if (waits) one.open = event
          tell(`call ${id}`, event)
          if (waits)
            one.go = () => {
              delete one.go
              delete one.open
              void work(one)
            }
          else if (!known) void work(one)
        }
        if (one.outcome) tell(`done ${id}`, { type: 'done', id, ...one.outcome })
        return answered(one)
      },
    })

    const show = (old: string | undefined, data: unknown, view: unknown, stack: unknown): string => {
      const shown = ++position.shown
      if (shown > MOST) throw fail(`shows more than ${MOST} things`)
      if (data === undefined) throw fail(`nothing to show: ${SHOW_LIKE}`)
      checkView(view)
      const line = lineIn(stack)
      const id = old ?? `show-${shown}`
      const event = plain({ type: 'show', id, data, view, update: old && true, line }, 'what is shown') as RunEvent
      tell(`show ${shown}`, event)
      return id
    }
    return { state, functions: { [talk]: { call, show } } satisfies Functions }
  }

  async function drive(): Promise<unknown> {
    const { signal } = stopped
    const ended = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    while (true) {
      signal.throwIfAborted()
      const { state, functions } = once()
      try {
        return checked(await run(functions, { signal }), true)
      } catch (error) {
        signal.throwIfAborted()
        if (clock) throw error
        const open = [...calls.values()].filter(({ outcome }) => !outcome)
        // It had its full time for itself: then there is no end to it.
        const late = error instanceof CodeError && error.kind === 'endless' && (state.waited || open.length > 0)
        if (!late) throw error
        if (open.length) await Promise.race([ended, ...open.map(({ settled }) => settled)])
      }
    }
  }

  let over = false
  const result = drive().finally(() => {
    over = true
    stopped.abort()
  })
  // Who only listens to events hears of it there; who awaits the result still gets it.
  result.catch(() => undefined)
  const openCall = (id: string): Call => {
    const call = calls.get(id)
    if (!call) throw new Error(`there is no question or call "${id}"`)
    return call
  }
  /** The program may be between two calls, or have been stopped in the middle by the time: so it has to stay like that for a moment. */
  const turn = async (): Promise<Open[]> => {
    let before = ''
    while (!over) {
      const all = [...calls.values()].filter(({ outcome }) => !outcome)
      const open = all.flatMap((call) => call.open ?? [])
      const now = `${calls.size} ${open.map(({ id }) => id).join()}`
      if (open.length && open.length === all.length && now === before) return open
      before = now
      await new Promise((resolve) => setTimeout(resolve, SETTLED))
    }
    return []
  }
  return {
    result,
    turn,
    answer: (id, value) => {
      const call = openCall(id)
      if (call.outcome) return [{ message: 'it is answered already' }]
      if (!call.fields) {
        if (!call.go) return [{ message: `${call.name} is under way: it waits for nobody` }]
        call.go()
        return []
      }
      const { answer, faults } = answerFor(call.fields, value ?? {})
      if (!faults.length) finish(call, { value: answer satisfies Answer })
      return faults
    },
    decline: (id) => {
      const call = openCall(id)
      if (call.fields || call.go) finish(call, { declined: true })
    },
    save: async ({ stop = false } = {}) => {
      const reply = ({ id, name, input, outcome }: Call): Reply => ({ id, name, input, ...outcome! })
      const end = () => stop && stopped.abort(new Error('stopped'))
      if (!clock) {
        const calls = done.map(reply)
        end()
        return { version: 0, tools: names, calls, ...kept() }
      }
      const { saved, pending } = await clock.save(stop)
      // Only answers the host already gave but the suspended interpreter still waits for.
      const sent = done.filter(({ id }) => pending.includes(id)).map(reply)
      end()
      return { version: 1, ...saved, tools: names, calls: sent, ...kept() }
    },
    stop: () => stopped.abort(new Error('stopped')),
  }
}

function checkQuestion(given: unknown) {
  const { message, fields = {}, view } = given as { message?: unknown; fields?: unknown; view?: unknown }
  if (typeof message !== 'string' || !message.trim())
    throw fail("the question is missing: ask('How many days?', { days: { type: 'integer' } })")
  const wrong = wrongFields(fields)
  if (wrong) throw fail(wrong)
  checkView(view)
}

function checkView(view: unknown) {
  if (view === undefined || view === null) return
  const isView = Array.isArray(view) && view.some((one) => (one as { id?: unknown } | null)?.id === 'root')
  if (!isView) throw fail("view must be a list of A2UI components, one of them with id: 'root'")
}
