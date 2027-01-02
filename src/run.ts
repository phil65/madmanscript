/**
 * A program that talks while it runs: it shows something, asks something, calls tools that take their time. Whoever is in
 * front of it gets plain events and answers by their `id`: a page, a terminal, an MCP client, an agent.
 *
 * A file gives the same for the same (`generator.ts`), so what a run is, are the answers it got. Two things follow. Nobody
 * has to hurry: when the time for computing is over while something is open, the program is given up and runs again with
 * the answers it had, as soon as there is a new one. And `save()` is plain data, for which no interpreter has to be the same.
 */
import { CodeError, fail, type Functions, later, randomName } from './code.js'
import {
  type Answer,
  answerFor,
  type AnswerFault,
  askSchemaOf,
  type AskSchema,
  type Fields,
  wrongFields,
} from './fields.js'
import { extended, type GeneratorOptions } from './generator.js'

/** What takes its time or has an effect: called with one input, as MCP tools are. Both are plain data. */
export type Tool = (input: never) => unknown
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

/** All that a run was told so far, in this order: plain data. */
export interface SavedRun {
  version: 0
  calls: ({ id: string; name: string; input: unknown } & Outcome)[]
}

export interface StartOptions {
  /** What the program can call as `tools.name(input)`. */
  tools?: Tools
  /** Which calls wait until somebody says yes: all of them is going step by step. */
  confirm?: (name: string, input: unknown) => boolean
  on?: (event: RunEvent) => void
  /** Go on with this one. It needs the same file, input, options and seed, and tells everything again, for a new page. */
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
  save(): SavedRun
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
/** As code, with a call for each; and each by its whole name, in which a name of the host's may have dots, too. */
function written(tools: Tools, all: Map<string, Tool>, path = ''): string {
  const fields = Object.entries(tools).map(([name, one]) => {
    const own = path + name
    if (typeof one !== 'function') return `${JSON.stringify(name)}: ${written(one, all, `${own}.`)}`
    all.set(own, one)
    return `${JSON.stringify(name)}: ${wrapped(own)}`
  })
  return `{ ${fields.join(', ')} }`
}
const TALK = `const ask = async (message, fields, more) => await __call("${ASK}", { message, fields, view: more?.view }, new Error("").stack); const show = (data, more) => { const id = __show(undefined, data, more?.view, new Error("").stack); return { update: (data) => { __show(id, data, undefined, new Error("").stack) } } };`

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export interface Started {
  input: unknown
  roll: (name: string) => number
  settings: Readonly<Record<string, unknown>>
  /** Milliseconds of computing. */
  timeout?: number
  log?: (lines: readonly string[]) => void
}

/** Throws a `CodeError` when the file can't be read. */
export function startRun(
  text: string,
  options: GeneratorOptions,
  { input, roll, settings, timeout, log }: Started,
  { tools = {}, confirm = () => false, on, saved }: StartOptions,
): Run {
  const byName = new Map<string, Tool>()
  const talk = `talk_${randomName()}`
  const before = ` const { ask, show, tools } = (({ call: __call, show: __show }) => { ${TALK} return { ask, show, tools: ${written(tools, byName)} } })(${talk});`
  const generator = extended(text, options, { name: talk, before })
  const { lineIn } = generator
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
  const plain = (value: unknown, what: string): unknown => {
    const json = JSON.stringify(value) ?? 'null'
    if (new TextEncoder().encode(json).length > options.most)
      throw fail(`${what} is more than ${options.most / 1000} kB`)
    return JSON.parse(json)
  }
  const finish = (call: Call, outcome: Outcome) => {
    if (call.outcome) return
    call.outcome = outcome
    delete call.go
    delete call.open
    done.push(call)
    tell(`done ${call.id}`, { type: 'done', id: call.id, ...outcome })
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
      const value = await byName.get(call.name)!(call.input as never)
      finish(call, { value: plain(value, `what ${call.name} gives back`) })
    } catch (error) {
      finish(call, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  for (const { id, name, input: given, ...outcome } of saved?.calls ?? []) {
    const call = callOf(id, name, given)
    call.outcome = outcome
    call.settle(outcome)
    done.push(call)
  }

  /** What the program can call in one go from its beginning; `waited`: some of that time was not its own. */
  function once() {
    const state = { waited: false }
    let count = 0
    let shown = 0
    // What was told before is told in the same order, each when the program has had time to act on the one before.
    const order = done.map(({ id }) => id)
    const asked = new Map<string, () => void>()
    const caughtUp = Promise.withResolvers<void>()
    let busy = false
    const goOn = async () => {
      if (busy) return
      busy = true
      while (order.length && asked.has(order[0]!)) {
        asked.get(order.shift()!)!()
        await tick()
      }
      busy = false
      if (!order.length) caughtUp.resolve()
    }
    void goOn()

    const answered = async (call: Call): Promise<unknown> => {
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
      if (call.name === ASK) return null
      throw fail(`${call.name} was declined`)
    }

    const call = later(async (name: string, given: unknown, stack: unknown) => {
      const id = String(++count)
      if (count > MOST) throw fail(`more than ${MOST} questions and calls`)
      const line = lineIn(stack)
      const from = line !== undefined && { line }
      if (name === ASK) checkQuestion(given)
      const own = plain(given, `what ${name} is given`)
      const known = calls.get(id)
      if (known && (known.name !== name || !same(known.input, own)))
        throw fail(`the program goes another way than before: call ${id} was ${known.name}, with another input or file`)
      const one = known ?? callOf(id, name, own)
      if (name === ASK) {
        const { message, fields = {}, view } = own as { message: string; fields?: Fields; view?: View }
        one.fields = fields
        const question = { message, fields, schema: askSchemaOf(fields), ...(view && { view }) }
        const event: Open = { type: 'ask', id, ...question, ...from }
        if (!one.outcome) one.open = event
        tell(`call ${id}`, event)
      } else {
        const waits = !one.outcome && !known && confirm(name, own)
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
    })

    const show = (old: string | undefined, data: unknown, view: unknown, stack: unknown): string => {
      if (++shown > MOST) throw fail(`shows more than ${MOST} things`)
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
        return await generator.make(input, roll, {
          settings,
          functions,
          signal,
          ...(log && { log }),
          ...(timeout && { timeout }),
        })
      } catch (error) {
        signal.throwIfAborted()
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
    save: () => ({
      version: 0,
      calls: done.map(({ id, name, input: given, outcome }) => ({ id, name, input: given, ...outcome! })),
    }),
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
