/**
 * Programs in one file as the tools of an MCP server. Inside they can call the tools of other servers and ask the user.
 *
 * MCP asks in the middle of a call by ending it: the client answers and calls again, and gets back a state it can't read
 * into (`requestState`). That is how our runs go on anyway, from the start with the answers so far. What a run was told so
 * far may be large, so it stays here and the state is only a name for it; or it is the state, and no server has to remember.
 */
import {
  type CallToolResult,
  createRequestStateCodec,
  fromJsonSchema,
  type InputRequiredResult,
  inputRequired,
  McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { declaresTasksExtension, InMemoryTaskStore, TasksExtension } from '@modelcontextprotocol/server/ext/tasks'
import { CodeError, type FileRun, type RunEvent, type SavedRun } from 'madmanscript'
import { ASKS, type Described, findTools, toolsText } from './describe.js'
import { type FileTool, fileTool } from './files.js'
import { Displays } from './images.js'
import { Kept } from './kept.js'
import { byLabel } from './policy.js'
import { give, questionOf, type Reply } from './questions.js'
import { type Upstream, type Upstreams, type UpstreamTool, upstreamsOf } from './upstream.js'

export interface SandboxOptions {
  /** Texts by file name: each is a tool. */
  files?: Readonly<Record<string, string>>
  /** Connected clients by the name a program calls them: `tools.github.…`. */
  clients?: Readonly<Record<string, Upstream>>
  /** Tools of the host's own beside these, such as `await folderTools('./data')`. */
  own?: readonly Upstreams[]
  /**
   * Offers `run_program`, too: an agent writes a file and has it run at once. With so many tools that they can't all be
   * described there, also `find_tools`.
   */
  programs?: boolean
  /**
   * Which calls of a program wait for the user's yes. By default those of tools that may destroy something, or don't say
   * (`byLabel`). What the `ask` of a client names waits in any case.
   */
  confirm?: (tool: UpstreamTool['tool'], input: unknown, name: string) => boolean
  /** Milliseconds of computing in one go, and bytes of a result. */
  timeout?: number
  most?: number
  /**
   * Where a run is while it waits for an answer. `here` (the default): in the memory of this process, so it is lost with it.
   * `client`: signed, with the question, for servers that remember nothing or are several; at most 500,000 letters, and the
   * client can read what the tools gave.
   */
  state?: 'here' | 'client'
  /** At least 32 bytes that sign the state; several servers need the same. By default new ones for each start. */
  key?: Uint8Array
  name?: string
}

export interface Sandbox {
  /** A new one for each connection: `serveStdio(() => sandbox.server())`, `createMcpHandler(() => sandbox.server())`. */
  server(): McpServer
  tools: readonly FileTool[]
  /** Files that are no tools, and why. */
  problems: readonly { file: string; message: string }[]
}

interface State {
  /** What was called: the state of one call is none for another. */
  call: string
  /** The run, or its name in `Kept`. */
  run: SavedRun | string
  /** Tools that need no more asking in this run. */
  yes: string[]
}
interface Called {
  tool: FileTool
  given: Record<string, unknown>
}

const PROGRAM = 'run_program'
const FIND = 'find_tools'
/** Letters that a client has to carry for us. */
const LARGEST_STATE = 500_000
const TASK_MS = 24 * 60 * 60_000

const failed = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true })
/** With the line, which whoever wrote the file needs. */
function errorText(error: unknown): string {
  // Bun gives other errors a line, too: one of ours.
  const line = error instanceof CodeError ? error.line : undefined
  return `${line === undefined ? '' : `line ${line}: `}${error instanceof Error ? error.message : String(error)}`
}
const ended = (run: FileRun, displays: Displays): Promise<CallToolResult> =>
  run.result.then((value) => displays.result(value)).catch((error: unknown) => failed(errorText(error)))

const programText = (tools: string) =>
  `Runs a program you write, in a sandbox without network or imports, and gives back what it returns. Use it for work that takes many calls, or to keep large results out of your context. One TypeScript file:

export default async function (input) {
  const issues = await tools.github.list_issues({ repo: input.repo })
  const answer = await ask('Close how many?', { count: { type: 'integer', minimum: 1, default: 5 } }) // null: declined
  show('Closing …')
  return issues.length
}

ask(message, fields) asks the user. Fields are flat (string, number, integer, boolean, enum). show(text) tells how far it is. The program can replay with its earlier answers. There is no clock or Math.random. Always await tools. A call marked ${ASKS} waits for a yes and throws without one. Gather what to change first and avoid asking twice.

One image gives a picture handle. Mixed output gives an ordered list of strings and handles, wrapped in {content, structuredContent} when structured data is present. Use await sheet(pictures) for automatic layout. Optional settings include {labels: ['Left','Right'], large: 1}, columns, crop, gap, title, background, longest and for ('claude', 'claude-older', 'gpt', 'gpt-original', 'gemini'). Large lists may give several sheets. Return [text, picture, text] or show(picture).
${tools}`

export async function openSandbox({
  files = {},
  clients = {},
  own = [],
  programs = false,
  timeout = 5000,
  most = 1_000_000,
  state: where = 'here',
  key = crypto.getRandomValues(new Uint8Array(32)),
  name = 'mcp-sandbox',
  confirm = byLabel,
}: SandboxOptions): Promise<Sandbox> {
  const limits = { timeout, most }
  const all = [await upstreamsOf(clients), ...own]
  const list = all.flatMap((one) => one.list)
  const names = all.flatMap((one) => Object.keys(one.tools))
  const twice = names.find((one, at) => names.indexOf(one) !== at)
  if (twice) throw new Error(`two things are called tools.${twice}: give the client another name`)
  const upstreamTools = Object.assign({}, ...all.map((one) => one.tools)) as Upstreams['tools']
  const byName = new Map(list.map((one) => [one.name, one]))
  // What a rule of the host's own makes of an input, nobody can say before.
  const described = list.map((one): Described => {
    return { ...one, waits: one.asks ? one.asks(undefined) : confirm === byLabel && byLabel(one.tool) }
  })
  const tools: FileTool[] = []
  const problems: { file: string; message: string }[] = []
  for (const [file, text] of Object.entries(files)) {
    try {
      const tool = await fileTool(file, text, limits)
      const missing = tool.needs.filter((one) => !byName.has(one))
      if (missing.length) throw new Error(`it needs tools that nobody has: ${missing.join(', ')}`)
      if (tools.some((one) => one.name === tool.name)) throw new Error(`there is a tool "${tool.name}" already`)
      tools.push(tool)
    } catch (error) {
      problems.push({ file, message: errorText(error) })
    }
  }

  const codec = createRequestStateCodec<State>({ key, ttlSeconds: TASK_MS / 1000 })
  const kept = new Kept(TASK_MS)
  const store = new InMemoryTaskStore()
  const tasks = new TasksExtension(store)

  /** Throws an error for the caller when what it gave doesn't fit. */
  function begin(
    { tool, given }: Called,
    displays: Displays,
    yes: ReadonlySet<string>,
    on: (event: RunEvent) => void,
    saved?: SavedRun,
  ): FileRun {
    const { input, set, faults } = tool.read(given)
    if (faults.length) throw new Error(faults.join('\n'))
    return tool.file.start(input, {
      set,
      tools: upstreamTools,
      pictures: displays.pictures,
      confirm: (one, asked) => {
        const known = byName.get(one)
        // Only `next_event` isn't in the list: it just waits.
        if (!known || yes.has(one)) return false
        return known.asks ? known.asks(asked) : confirm(known.tool, asked, one)
      },
      on(event) {
        if (event.type === 'show') displays.show(event.id, event.data)
        on(event)
      },
      ...(saved && { saved }),
    })
  }

  /** One round of a call: to the end, or to the next questions. */
  async function round(called: Called, ctx: ServerContext): Promise<CallToolResult | InputRequiredResult> {
    const call = JSON.stringify([called.tool.name, called.given])
    const state = ctx.mcpReq.requestState<State>()
    if (state && state.call !== call) return failed('these answers belong to another call')
    const previous = typeof state?.run === 'string' ? kept.take(state.run) : { run: state?.run, pictures: undefined }
    const saved = previous?.run
    const displays = new Displays(previous?.pictures)
    if (state && !saved)
      return failed('this question was answered already, or is too old: call the tool again from the beginning')
    const token = ctx.mcpReq._meta?.progressToken
    let progress = 0
    const yes = new Set(state?.yes)
    const run = begin(
      called,
      displays,
      yes,
      (event) => {
        if (event.type !== 'show' || token === undefined) return
        const message = typeof event.data === 'string' ? event.data : JSON.stringify(event.data)
        const params = { progressToken: token, progress: ++progress, message }
        // Who is gone hears nothing: the run ends by itself.
        void ctx.mcpReq.notify({ method: 'notifications/progress', params }).catch(() => undefined)
      },
      saved,
    )
    ctx.mcpReq.signal.addEventListener('abort', () => run.stop(), { once: true })
    const replies = { ...ctx.mcpReq.inputResponses } as Record<string, Reply | undefined>
    while (true) {
      const open = await run.turn()
      if (!open.length) return ended(run, displays)
      const faults = new Map<string, ReturnType<typeof give>>()
      let answered = false
      for (const one of open) {
        const reply = replies[one.id]
        delete replies[one.id]
        if (!reply) continue
        const wrong = give(run, one, reply, yes)
        if (wrong.length) faults.set(one.id, wrong)
        else answered = true
      }
      if (answered && !faults.size) continue
      const still = faults.size ? await run.turn() : open
      const snapshot = await run.save({ stop: true })
      const pictures = displays.pictures.size ? displays.pictures : undefined
      const told = where === 'here' || pictures ? kept.put(snapshot, pictures) : snapshot
      const requestState = await codec.mint({ call, run: told, yes: [...yes] }, ctx)
      if (requestState.length > LARGEST_STATE) return failed('it got too much to go on after a question: ask earlier')
      const asked = still.map((one) => [one.id, inputRequired.elicit(questionOf(one, faults.get(one.id)).params)])
      return inputRequired({ inputRequests: Object.fromEntries(asked), requestState })
    }
  }

  /** The same as a task: it runs on while nobody listens, and its questions wait. */
  async function asTask(called: Called, ctx: ServerContext) {
    const task = await tasks.create(ctx, { ttlMs: TASK_MS, pollIntervalMs: 1000 })
    const handle = store.handle(task.taskId)
    const follow = async (): Promise<void> => {
      const yes = new Set<string>()
      const displays = new Displays()
      const run = begin(called, displays, yes, (event) => {
        if (event.type === 'show' && typeof event.data === 'string') void handle.status(event.data)
      })
      handle.signal.addEventListener('abort', () => run.stop(), { once: true })
      let asked = 0
      let faults = new Map<string, ReturnType<typeof give>>()
      for (let open = await run.turn(); open.length; open = await run.turn()) {
        // A key is good for one question, and an answer that doesn't fit makes a new one.
        const keyed = open.map((one) => [`${one.id}-${++asked}`, one] as const)
        const questions = keyed.map(([id, one]) => [id, questionOf(one, faults.get(one.id))])
        const answers = (await handle.requireInput(Object.fromEntries(questions))) as Record<string, Reply>
        faults = new Map(keyed.map(([id, one]) => [one.id, give(run, one, answers[id] ?? { action: 'cancel' }, yes)]))
      }
      await handle.complete(await ended(run, displays))
    }
    void follow().catch((error: unknown) => handle.complete(failed(errorText(error))))
    return task
  }

  function server(): McpServer {
    const made = new McpServer(
      { name, version: '0.0.0' },
      { extensions: [tasks], requestState: { verify: codec.verify } },
    )
    const call = async (called: Called, ctx: ServerContext) => {
      try {
        return called.tool.long && declaresTasksExtension(ctx) ? await asTask(called, ctx) : await round(called, ctx)
      } catch (error) {
        return failed(errorText(error))
      }
    }
    for (const tool of tools) {
      const { title, description, inputSchema, readOnly } = tool
      made.registerTool(
        tool.name,
        {
          ...(title && { title }),
          description,
          inputSchema: fromJsonSchema<Record<string, unknown>>(inputSchema as never),
          annotations: { readOnlyHint: readOnly },
        },
        (given, ctx) => call({ tool, given }, ctx),
      )
    }
    if (programs) {
      const { text: known, complete } = toolsText(described)
      if (!complete) {
        const schema = {
          type: 'object',
          properties: { query: { type: 'string', description: 'Words, such as "issues close", or a server\'s name' } },
          required: ['query'],
        }
        made.registerTool(
          FIND,
          {
            description: `Says how to call the tools that a program of ${PROGRAM} has: their schemas, by words.`,
            inputSchema: fromJsonSchema<{ query: string }>(schema as never),
            annotations: { readOnlyHint: true },
          },
          ({ query }) => ({ content: [{ type: 'text', text: findTools(described, query) }] }),
        )
      }
      const schema = {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'The whole file, with export default async function (input) { … }' },
          input: { type: 'object', description: 'What the function gets' },
        },
        required: ['code'],
      }
      made.registerTool(
        PROGRAM,
        {
          description: programText(known),
          inputSchema: fromJsonSchema<{ code: string; input?: Record<string, unknown> }>(schema as never),
        },
        async ({ code, input = {} }, ctx) => {
          try {
            const text = `${code}\nexport const meta = { about: '' }`
            const tool = await fileTool(PROGRAM, /export\s+const\s+meta\b/.test(code) ? code : text, limits)
            // It has no form of its own: what it gets is as it was given.
            const read = () => ({ input: input as never, set: {}, faults: [] })
            return await call({ tool: { ...tool, long: false, read }, given: { code, input } }, ctx)
          } catch (error) {
            return failed(errorText(error))
          }
        },
      )
    }
    return made
  }
  return { server, tools, problems }
}
