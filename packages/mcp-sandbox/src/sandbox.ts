/**
 * Programs in one file as the tools of an MCP server. Inside they can call the tools of other servers and ask the user.
 *
 * MCP asks in the middle of a call by ending it: the client answers and calls again, and gets back a state it can't read
 * into (`requestState`). That is how our runs go on anyway, from the start with the answers so far. So the state is the
 * saved run, and this server remembers nothing between two calls.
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
import { type FileTool, fileTool } from './files.js'
import { give, questionOf, type Reply } from './questions.js'
import { type Upstream, type UpstreamTool, upstreamsOf } from './upstream.js'

export interface SandboxOptions {
  /** Texts by file name: each is a tool. */
  files?: Readonly<Record<string, string>>
  /** Connected clients by the name a program calls them: `tools.github.…`. */
  clients?: Readonly<Record<string, Upstream>>
  /** Offers `run_program`, too: an agent writes a file and has it run at once. */
  programs?: boolean
  /** Which calls of a program wait for the user's yes. By default those of tools that don't say they only read. */
  confirm?: (name: string, input: unknown, tool: UpstreamTool['tool'] | undefined) => boolean
  /** Milliseconds of computing in one go, and bytes of a result. */
  timeout?: number
  most?: number
  /** At least 32 bytes that sign what a client keeps for us. By default new ones: then nothing goes on after a restart. */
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
  run: SavedRun
}
interface Called {
  tool: FileTool
  given: Record<string, unknown>
}

const PROGRAM = 'run_program'
/** Letters of the schemas in the description of `run_program`; beyond that a tool has only its name. */
const DESCRIBED = 20_000
/** Letters that a client has to carry for us. */
const LARGEST_STATE = 500_000
const TASK_MS = 24 * 60 * 60_000

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const failed = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true })
function resultOf(value: unknown): CallToolResult {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? 'null')
  return { content: [{ type: 'text', text }], ...(isRecord(value) && { structuredContent: value }) }
}
/** With the line, which whoever wrote the file needs. */
function errorText(error: unknown): string {
  // Bun gives other errors a line, too: one of ours.
  const line = error instanceof CodeError ? error.line : undefined
  return `${line === undefined ? '' : `line ${line}: `}${error instanceof Error ? error.message : String(error)}`
}
const ended = (run: FileRun): Promise<CallToolResult> =>
  run.result.then(resultOf, (error: unknown) => failed(errorText(error)))

function programText(list: readonly UpstreamTool[]): string {
  let left = DESCRIBED
  const lines = list.map(({ name, tool }) => {
    // An agent that doesn't know what comes back spends a first program on finding out.
    const gives = tool.outputSchema ? ` Gives ${JSON.stringify(tool.outputSchema)}` : ''
    const long = `- tools.${name}(${JSON.stringify(tool.inputSchema)}): ${tool.description ?? ''}${gives}`
    left -= long.length
    return left > 0 ? long : `- tools.${name}`
  })
  return `Runs a program you write, in a sandbox without files, network or imports, and gives back what it returns. Use it for work that takes many calls, or to keep large results out of your context. One TypeScript file:

export default async function (input) {
  const issues = await tools.github.list_issues({ repo: input.repo })
  const answer = await ask('Close how many?', { count: { type: 'integer', minimum: 1, default: 5 } }) // null: declined
  show('Closing …')
  return issues.length
}

ask(message, fields) asks the user; fields are flat (string, number, integer, boolean, enum). show(text) tells how far it is. It may run again from its start with the answers it had: no clock and no Math.random. Always await tools.
${lines.length ? `Tools, with the schema of their one argument:\n${lines.join('\n')}` : 'No tools are connected.'}`
}

export async function openSandbox({
  files = {},
  clients = {},
  programs = false,
  timeout = 5000,
  most = 1_000_000,
  key = crypto.getRandomValues(new Uint8Array(32)),
  name = 'mcp-sandbox',
  confirm = (_name, _input, tool) => tool?.annotations?.readOnlyHint !== true,
}: SandboxOptions): Promise<Sandbox> {
  const limits = { timeout, most }
  const upstream = await upstreamsOf(clients)
  const byName = new Map(upstream.list.map((one) => [one.name, one.tool]))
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
  const store = new InMemoryTaskStore()
  const tasks = new TasksExtension(store)

  /** Throws an error for the caller when what it gave doesn't fit. */
  function begin({ tool, given }: Called, on: (event: RunEvent) => void, saved?: SavedRun): FileRun {
    const { input, set, faults } = tool.read(given)
    if (faults.length) throw new Error(faults.join('\n'))
    return tool.file.start(input, {
      set,
      tools: upstream.tools,
      // An event is only waited for.
      confirm: (one, asked) => !one.endsWith('.next_event') && confirm(one, asked, byName.get(one)),
      on,
      ...(saved && { saved }),
    })
  }

  /** One round of a call: to the end, or to the next questions. */
  async function round(called: Called, ctx: ServerContext): Promise<CallToolResult | InputRequiredResult> {
    const call = JSON.stringify([called.tool.name, called.given])
    const state = ctx.mcpReq.requestState<State>()
    if (state && state.call !== call) return failed('these answers belong to another call')
    const token = ctx.mcpReq._meta?.progressToken
    let progress = 0
    const run = begin(
      called,
      (event) => {
        if (event.type !== 'show' || token === undefined) return
        const message = typeof event.data === 'string' ? event.data : JSON.stringify(event.data)
        const params = { progressToken: token, progress: ++progress, message }
        // Who is gone hears nothing: the run ends by itself.
        void ctx.mcpReq.notify({ method: 'notifications/progress', params }).catch(() => undefined)
      },
      state?.run,
    )
    ctx.mcpReq.signal.addEventListener('abort', () => run.stop(), { once: true })
    const replies = { ...ctx.mcpReq.inputResponses } as Record<string, Reply | undefined>
    while (true) {
      const open = await run.turn()
      if (!open.length) return ended(run)
      const faults = new Map<string, ReturnType<typeof give>>()
      let answered = false
      for (const one of open) {
        const reply = replies[one.id]
        delete replies[one.id]
        if (!reply) continue
        const wrong = give(run, one, reply)
        if (wrong.length) faults.set(one.id, wrong)
        else answered = true
      }
      if (answered && !faults.size) continue
      const still = faults.size ? await run.turn() : open
      const requestState = await codec.mint({ call, run: run.save() }, ctx)
      run.stop()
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
      const run = begin(called, (event) => {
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
        faults = new Map(keyed.map(([id, one]) => [one.id, give(run, one, answers[id] ?? { action: 'cancel' })]))
      }
      await handle.complete(await ended(run))
    }
    void follow().catch((error: unknown) => handle.complete(failed(errorText(error))))
    return task
  }

  function server(): McpServer {
    const own = new McpServer(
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
      own.registerTool(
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
      const schema = {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'The whole file, with export default async function (input) { … }' },
          input: { type: 'object', description: 'What the function gets' },
        },
        required: ['code'],
      }
      own.registerTool(
        PROGRAM,
        {
          description: programText(upstream.list),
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
    return own
  }
  return { server, tools, problems }
}
