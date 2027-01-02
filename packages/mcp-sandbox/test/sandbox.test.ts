import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { EventsClientExtension } from '@modelcontextprotocol/client/ext/events'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks'
import { createMcpHandler, fromJsonSchema, McpServer } from '@modelcontextprotocol/server'
import { EventsExtension } from '@modelcontextprotocol/server/ext/events'
import { planSheet } from 'madmanscript/pictures'
import { Kept } from '../src/kept.js'
import { fits } from '../src/policy.js'
import { folderTools, openSandbox, type SandboxOptions } from '../src/index.js'

const open: { close(): Promise<void> }[] = []
afterEach(async () => {
  for (const one of open.splice(0).reverse()) await one.close()
})

type Asked = { message: string; requestedSchema?: unknown }
type Reply = { action: 'accept' | 'decline'; content?: Record<string, never> }
type Answers = (asked: Asked) => { action: string; content?: unknown }

/** A client in front of a server in the same process. */
async function connect(make: () => McpServer, answers?: Answers, extensions: never[] = []) {
  const handler = createMcpHandler(make)
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    {
      versionNegotiation: { mode: 'auto' },
      ...(answers && { capabilities: { elicitation: { form: {} } } }),
      extensions,
    },
  )
  if (answers) client.setRequestHandler('elicitation/create', async ({ params }) => answers(params as Asked) as Reply)
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  )
  open.push(client)
  return client
}

/** A forge with issues, one tool that only reads and one that doesn't. */
const seen: string[] = []
function forge() {
  const server = new McpServer({ name: 'forge', version: '1.0.0' })
  const repo = fromJsonSchema<{ repo: string }>({
    type: 'object',
    properties: { repo: { type: 'string' } },
    required: ['repo'],
  })
  server.registerTool(
    'list',
    { description: 'Lists issues', inputSchema: repo, annotations: { readOnlyHint: true } },
    ({ repo }) => {
      seen.push(`list ${repo}`)
      return { content: [{ type: 'text', text: '["old","new"]' }] }
    },
  )
  const outputSchema = fromJsonSchema<{ closed: number }>({
    type: 'object',
    properties: { closed: { type: 'number' } },
  })
  server.registerTool('close', { description: 'Closes all issues', inputSchema: repo, outputSchema }, ({ repo }) => {
    seen.push(`close ${repo}`)
    if (repo === 'locked') return { content: [{ type: 'text', text: 'no rights' }], isError: true }
    return { content: [], structuredContent: { closed: 2 } }
  })
  return server
}

const CLEAN = `
export const meta = { about: 'Closes old issues', needs: ['forge.list'] } as const
export const input = { repo: { type: 'string' } } as const
export const options = { most: { type: 'integer', minimum: 1, maximum: 9, default: 5 } } as const
export default async function clean({ repo }, dice, set) {
  const issues = await tools.forge.list({ repo })
  const go = await ask('Close ' + issues.length + '?', { why: { type: 'string', minLength: 3 } })
  if (!go) return 'kept'
  show('closing')
  return { ...(await tools.forge.close({ repo })), why: go.why, most: set.most }
}`

async function sandboxWith(options: SandboxOptions, answers?: Answers, extensions: never[] = []) {
  seen.length = 0
  const sandbox = await openSandbox({ clients: { forge: await connect(forge) }, ...options })
  return { sandbox, client: await connect(() => sandbox.server(), answers, extensions) }
}
const textOf = (result: unknown) => (result as { content: { text: string }[] }).content[0]!.text

describe('a file as a tool', () => {
  test('is listed with its input and options as one schema', async () => {
    const { client } = await sandboxWith({ files: { 'clean.tool.ts': CLEAN } })
    const [tool] = (await client.listTools()).tools
    expect(tool).toMatchObject({
      name: 'clean',
      description: 'Closes old issues',
      inputSchema: { type: 'object', properties: { repo: {}, most: { default: 5 } }, required: ['repo'] },
    })
  })

  test('calls the tools of others, asks the user, and asks before it changes something', async () => {
    const asked: Asked[] = []
    const answers: Answers = (one) => {
      asked.push(one)
      return { action: 'accept', content: one.message.startsWith('Close') ? { why: 'stale' } : {} }
    }
    const { client } = await sandboxWith({ files: { 'clean.tool.ts': CLEAN } }, answers)
    const progress: unknown[] = []
    const result = await client.callTool(
      { name: 'clean', arguments: { repo: 'mine', most: 3 } },
      { onprogress: ({ message }) => progress.push(message) },
    )
    expect(result.structuredContent).toEqual({ closed: 2, why: 'stale', most: 3 })
    expect(asked.map(({ message }) => message)).toEqual(['Close 2?', 'Call forge.close with {"repo":"mine"}?'])
    expect(asked[0]!.requestedSchema).toEqual({
      type: 'object',
      properties: { why: { type: 'string', minLength: 3 } },
      required: ['why'],
    })
    // Three rounds, each from the beginning, and yet nothing was called twice.
    expect(seen).toEqual(['list mine', 'close mine'])
    expect(progress).toContain('closing')
  })

  test('hears a no', async () => {
    const { client } = await sandboxWith({ files: { 'clean.tool.ts': CLEAN } }, () => ({ action: 'decline' }))
    expect(textOf(await client.callTool({ name: 'clean', arguments: { repo: 'mine' } }))).toBe('kept')
    expect(seen).toEqual(['list mine'])
  })

  test('asks clients from before 2026, too', async () => {
    const { sandbox } = await sandboxWith({ files: { 'clean.tool.ts': CLEAN }, confirm: () => false })
    const client = new Client({ name: 'old', version: '1.0.0' }, { capabilities: { elicitation: { form: {} } } })
    client.setRequestHandler('elicitation/create', () => ({ action: 'accept', content: { why: 'old client' } }))
    const [here, there] = InMemoryTransport.createLinkedPair()
    const server = sandbox.server()
    await Promise.all([server.connect(there as never), client.connect(here)])
    open.push(client)
    const result = await client.callTool({ name: 'clean', arguments: { repo: 'mine' } })
    expect(result.structuredContent).toMatchObject({ why: 'old client' })
    expect(seen).toEqual(['list mine', 'close mine'])
  })

  test('tells what went wrong, with the line', async () => {
    const answers: Answers = () => ({ action: 'accept', content: { why: 'stale' } })
    const { client } = await sandboxWith({ files: { 'clean.tool.ts': CLEAN }, confirm: () => false }, answers)
    const result = await client.callTool({ name: 'clean', arguments: { repo: 'locked' } })
    expect([result.isError, textOf(result)]).toEqual([true, 'line 10: no rights'])
  })

  test('that is none is left out, with the reason', async () => {
    const files = {
      'a.tool.ts': 'export default () => 1',
      'b.tool.ts': `export const meta = { about: 'x', needs: ['forge.burn'] }\nexport default () => 1`,
      'c.tool.ts': `export const meta = { about: 'x' }\nexport const input = { n: { type: 'text' } }\nexport default () => 1`,
    }
    const { sandbox } = await sandboxWith({ files })
    expect(sandbox.tools).toEqual([])
    expect(sandbox.problems.map(({ message }) => message)).toEqual([
      expect.stringContaining('meta = { about:'),
      'it needs tools that nobody has: forge.burn',
      expect.stringContaining('field "n": type must be'),
    ])
  })
})

test('an agent writes a program and has it run', async () => {
  const { client } = await sandboxWith({ programs: true })
  const [tool] = (await client.listTools()).tools
  expect(tool!.description).toContain('tools.forge.list({"type":"object"')
  expect(tool!.description).toContain('Closes all issues Gives {"type":"object"')
  const code = `export default async ({ repos }) => {
    const all = await Promise.all(repos.map((repo) => tools.forge.list({ repo })))
    return all.flat().length
  }`
  const call = (text: string) =>
    client.callTool({ name: 'run_program', arguments: { code: text, input: { repos: ['a', 'b'] } } })
  expect(textOf(await call(code))).toBe('4')
  expect(textOf(await call(code.replace('all.flat()', 'all.x.y')))).toStartWith('line 3: ')
})

test('a long one is a task: it goes on while nobody listens, and its question waits', async () => {
  const text = `export const meta = { about: 'Waits', long: true }
export default async () => {
  show('thinking')
  const { n } = await ask('How many?', { n: { type: 'integer', maximum: 5 } })
  return n * 2
}`
  const tasks = new TasksClientExtension()
  const { client } = await sandboxWith({ files: { 'wait.tool.ts': text } }, () => ({ action: 'cancel' }), [
    tasks as never,
  ])
  expect((await client.listTools()).tools).toHaveLength(1)
  const outcome = await tasks.callTool({ name: 'wait', arguments: {} })
  if (outcome.kind !== 'task') throw new Error('no task')
  const messages: string[] = []
  const done = await tasks.waitFor(outcome.task.taskId, {
    onUpdate: async (task) => {
      if (task.status !== 'input_required') return
      for (const [key, asked] of Object.entries(task.inputRequests)) {
        const { message } = asked.params as Asked
        if (messages.includes(message)) continue
        messages.push(message)
        // First an answer that doesn't fit.
        const n = messages.length === 1 ? 9 : 4
        await tasks.update(task.taskId, { [key]: { action: 'accept', content: { n } } })
      }
    },
  })
  expect(messages).toEqual(['How many?', 'How many?\n(n must be a whole number up to 5, got 9)'])
  expect(done.status === 'completed' && textOf(done.result)).toBe('8')
}, 20_000)

test('a program waits for events of a server, one after the other', async () => {
  const events = new EventsExtension()
  const payloadSchema = fromJsonSchema<{ run: number }>({ type: 'object', properties: { run: { type: 'number' } } })
  const failures = events.registerEvent('ci.failed', { emitOnly: true, description: 'A run failed', payloadSchema })
  const extension = new EventsClientExtension()
  const client = await connect(
    () => new McpServer({ name: 'ci', version: '1.0.0' }, { extensions: [events] }),
    undefined,
    [extension as never],
  )
  const text = `export const meta = { about: 'Watches' }
export default async () => {
  const first = await tools.ci.next_event({ name: 'ci.failed' })
  const second = await tools.ci.next_event({ name: 'ci.failed', after: first })
  return [first.data.run, second.data.run]
}`
  const sandbox = await openSandbox({
    files: { 'watch.tool.ts': text },
    clients: { ci: { client, events: extension } },
  })
  const user = await connect(() => sandbox.server())
  const result = user.callTool({ name: 'watch', arguments: {} })
  await Bun.sleep(300)
  await failures.emit({ eventId: 'r1', data: { run: 1 } })
  await failures.emit({ eventId: 'r2', data: { run: 2 } })
  expect(textOf(await result)).toBe('[1,2]')
}, 20_000)

test('the command serves a folder', async () => {
  const root = join(import.meta.dir, '..')
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    { versionNegotiation: { mode: 'auto' }, capabilities: { elicitation: { form: {} } } },
  )
  client.setRequestHandler('elicitation/create', ({ params }) => ({
    action: 'accept',
    content: (params.message.startsWith('Which') ? { place: 'Old town walk' } : { people: 3 }) as Record<
      string,
      string | number
    >,
  }))
  const args = [join(root, 'src/cli.ts'), join(root, 'examples')]
  await client.connect(new StdioClientTransport({ command: 'bun', args, stderr: 'ignore' }))
  open.push(client)
  const result = await client.callTool({ name: 'trip', arguments: { city: 'Kiel' } })
  expect(result.structuredContent).toEqual({ city: 'Kiel', people: 3, place: 'Old town walk' })
}, 20_000)

describe('a folder', () => {
  /** With a file in it, and links that lead out of it. */
  async function folder() {
    const at = await mkdtemp(join(tmpdir(), 'mcp-sandbox-'))
    open.push({ close: () => rm(at, { recursive: true, force: true }) })
    await Bun.write(join(at, 'data/in/a.txt'), 'one\ntwo\nthree')
    await writeFile(join(at, 'secret.txt'), 'secret')
    await symlink(at, join(at, 'data/up'))
    await symlink(join(at, 'secret.txt'), join(at, 'data/link.txt'))
    await symlink(join(at, 'new.txt'), join(at, 'data/nowhere.txt'))
    return { at, data: join(at, 'data') }
  }
  const run = (client: Client, body: string) =>
    client.callTool({ name: 'run_program', arguments: { code: `export default async () => {\n${body}\n}` } })

  test('is read, listed and written', async () => {
    const { data } = await folder()
    const { client } = await sandboxWith({ programs: true, own: [await folderTools(data, { write: 'free' })] })
    expect((await client.listTools()).tools[0]!.description).toContain('tools.files.read(')
    const body = `await tools.files.write({ path: 'out/b.json', text: '[1]' })
      return { list: await tools.files.list({ deep: true }), some: await tools.files.read({ path: 'in/a.txt', from: 2, lines: 1 }) }`
    expect((await run(client, body)).structuredContent).toEqual({
      list: [
        { path: 'in', folder: true },
        { path: 'out', folder: true },
        { path: 'in/a.txt', bytes: 13 },
        { path: 'out/b.json', bytes: 3 },
      ],
      some: 'two',
    })
  })

  test('is all that there is', async () => {
    const { at, data } = await folder()
    const { client } = await sandboxWith({ programs: true, own: [await folderTools(data, { write: 'free' })] })
    for (const path of ['../secret.txt', '/etc/passwd', 'link.txt', 'up/secret.txt', 'in/../../secret.txt'])
      expect(textOf(await run(client, `return await tools.files.read({ path: '${path}' })`))).toContain(
        'outside of the folder',
      )
    for (const path of ['../new.txt', 'up/new.txt', 'nowhere.txt', 'link.txt'])
      expect(textOf(await run(client, `return await tools.files.write({ path: '${path}', text: 'x' })`))).toContain(
        'outside of the folder',
      )
    expect((await readdir(at)).sort()).toEqual(['data', 'secret.txt'])
    expect(await Bun.file(join(at, 'secret.txt')).text()).toBe('secret')
    expect(textOf(await run(client, `return await tools.files.read({ path: 'no.txt' })`))).toBe(
      'line 2: "no.txt" is not there',
    )
  })

  test('gets new files at once, and replaces one only after a yes', async () => {
    const { data } = await folder()
    const own = [await folderTools(data)]
    const asked: string[] = []
    const answer = (action: string) => (one: Asked) => (asked.push(one.message), { action, content: {} })
    const write = (more: string) => `return await tools.files.write({ path: 'b.txt', text: 'x'.repeat(5000)${more} })`
    const { client: no } = await sandboxWith({ programs: true, own }, answer('decline'))
    expect((await run(no, write(''))).structuredContent).toEqual({ path: 'b.txt', bytes: 5000 })
    expect(textOf(await run(no, write('')))).toStartWith('line 2: "b.txt" is there already: replace: true')
    expect(asked).toEqual([])
    await writeFile(join(data, 'b.txt'), 'mine')
    expect(textOf(await run(no, write(', replace: true')))).toBe('line 2: files.write was declined')
    expect(await Bun.file(join(data, 'b.txt')).text()).toBe('mine')
    expect(asked).toHaveLength(1)
    expect(asked[0]).toEndWith('letters in all)?')
    const { client: yes } = await sandboxWith({ programs: true, own }, answer('accept'))
    expect((await run(yes, write(', replace: true'))).structuredContent).toEqual({ path: 'b.txt', bytes: 5000 })
  })
})

describe('a yes', () => {
  const done: string[] = []
  /** Mail: it is sent for good, though nothing is destroyed. */
  function mail() {
    const server = new McpServer({ name: 'mail', version: '1.0.0' })
    const add = (name: string, annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }) =>
      server.registerTool(name, { description: `Does ${name}`, ...(annotations && { annotations }) }, () => {
        done.push(name)
        return { content: [{ type: 'text', text: name }] }
      })
    add('search', { readOnlyHint: true })
    add('send_mail', { readOnlyHint: false, destructiveHint: false })
    add('delete', { readOnlyHint: false, destructiveHint: true })
    add('unsaid')
    return server
  }
  const ALL = `export default async () => {
    for (const name of ['search', 'send_mail', 'delete', 'unsaid']) await tools.mail[name]()
  }`
  const askedIn = async (options: Omit<SandboxOptions, 'clients'>, ask?: string[], code = ALL, all = false) => {
    done.length = 0
    const asked: string[] = []
    const answers: Answers = ({ message }) => (
      asked.push(message.split(' ')[1]!),
      { action: 'accept', content: { all } }
    )
    const clients = { mail: { client: await connect(mail), ...(ask && { ask }) } }
    const { client } = await sandboxWith({ programs: true, ...options, clients }, answers)
    const result = await client.callTool({ name: 'run_program', arguments: { code } })
    expect(result.isError).toBeFalsy()
    return { asked, about: (await client.listTools()).tools[0]!.description! }
  }

  test('is needed for what may destroy something, or does not say', async () => {
    const { asked, about } = await askedIn({})
    expect(asked).toEqual(['mail.delete', 'mail.unsaid'])
    expect(done).toEqual(['search', 'send_mail', 'delete', 'unsaid'])
    // And the agent knows beforehand.
    const marked = about
      .split('\n')
      .filter((line) => line.startsWith('- tools.') && line.endsWith('[asks the user first]'))
    expect(marked.map((line) => /mail\.(\w+)/.exec(line)![1])).toEqual(['delete', 'unsaid'])
  })

  test('is needed for what the host names, whatever else holds', async () => {
    const { asked, about } = await askedIn({ confirm: () => false }, ['send_*'])
    expect(asked).toEqual(['mail.send_mail'])
    expect(about).toMatch(/mail\.send_mail\(.*\[asks the user first\]/)
    await expect(askedIn({}, ['sent_*'])).rejects.toThrow('mail has no tool "sent_*"; it has search, send_mail')
  })

  test('may count for all calls of a tool in this run, and only there', async () => {
    const code = `export default async () => {
      for (let i = 0; i < 20; i++) await tools.mail.delete()
      await tools.mail.unsaid()
    }`
    expect((await askedIn({}, undefined, code, true)).asked).toEqual(['mail.delete', 'mail.unsaid'])
    expect(done).toHaveLength(21)
    expect((await askedIn({}, undefined, code.replace('20', '3'))).asked).toHaveLength(4)
  })

  test('is for names by a pattern', () => {
    const names = ['send', 'send_mail', 'resend_mail', 'mail_send_now']
    const by = (pattern: string) => names.filter((name) => fits(pattern, name))
    expect(by('send')).toEqual(['send'])
    expect(by('send*')).toEqual(['send', 'send_mail'])
    expect(by('*send*')).toEqual(names)
    expect(by('*_mail')).toEqual(['send_mail', 'resend_mail'])
    expect(by('send*end')).toEqual([])
    expect(by('m*send*w')).toEqual(['mail_send_now'])
  })
})

test('with many tools an agent looks for them', async () => {
  const many = () => {
    const server = new McpServer({ name: 'many', version: '1.0.0' })
    for (let i = 0; i < 200; i++)
      server.registerTool(
        `job_${i}`,
        { description: `${i === 42 ? 'Starts an invoice' : 'Does something'} ${'.'.repeat(100)}` },
        () => ({
          content: [],
        }),
      )
    return server
  }
  const { client } = await sandboxWith({
    programs: true,
    clients: { many: await connect(many), forge: await connect(forge) },
  })
  const { tools } = await client.listTools()
  expect(tools.map(({ name }) => name)).toEqual(['find_tools', 'run_program'])
  expect(tools[1]!.description!.length).toBeLessThan(12_000)
  expect(tools[1]!.description).toContain('Ask find_tools')
  const find = async (query: string) => textOf(await client.callTool({ name: 'find_tools', arguments: { query } }))
  expect(await find('invoice')).toStartWith('- tools.many.job_42({"type":"object"')
  expect(await find('close issues')).toStartWith('- tools.forge.close(')
  expect(await find('something')).toContain('and 184 more')
  expect(await find('zebra')).toStartWith('Nothing fits "zebra"')
})

describe('while a question waits', () => {
  const files = { 'clean.tool.ts': CLEAN }
  const answers: Answers = () => ({ action: 'accept', content: { why: 'stale' } })
  const large = `export default async () => {
    const all = await Promise.all([1, 2].map(() => tools.files.read({ path: 'large.txt' })))
    await ask('Go on?')
    return all.join('').length
  }`

  test('a run may have got a lot: it stays here', async () => {
    const at = await mkdtemp(join(tmpdir(), 'mcp-sandbox-'))
    open.push({ close: () => rm(at, { recursive: true, force: true }) })
    await writeFile(join(at, 'large.txt'), 'x'.repeat(800_000))
    const own = [await folderTools(at)]
    const call = { name: 'run_program', arguments: { code: large } }
    const { client } = await sandboxWith({ programs: true, own }, answers)
    expect(textOf(await client.callTool(call))).toBe('1600000')
    const { client: other } = await sandboxWith({ programs: true, own, state: 'client' }, answers)
    expect(textOf(await other.callTool(call))).toContain('ask earlier')
  })

  /** Two servers behind one address: each request goes to the other one. */
  async function two(options: SandboxOptions) {
    seen.length = 0
    const clients = { forge: await connect(forge) }
    const both = await Promise.all([1, 2].map(() => openSandbox({ files, clients, confirm: () => false, ...options })))
    let turn = 0
    return connect(() => both[turn++ % 2]!.server(), answers)
  }

  test('several servers can go on for each other when the client keeps it', async () => {
    const client = await two({ state: 'client', key: new Uint8Array(32).fill(7) })
    const result = await client.callTool({ name: 'clean', arguments: { repo: 'mine' } })
    expect(result.structuredContent).toMatchObject({ closed: 2 })
    expect(seen).toEqual(['list mine', 'close mine'])
  })

  test('another server knows nothing of what is kept here, and says so', async () => {
    const client = await two({ key: new Uint8Array(32).fill(7) })
    const result = await client.callTool({ name: 'clean', arguments: { repo: 'mine' } })
    expect(textOf(result)).toContain('call the tool again from the beginning')
    expect(seen).toEqual(['list mine'])
  })

  test('it is there once, for some time, and as long as there is room', async () => {
    const run = (value: string) => ({ version: 0 as const, calls: [{ id: '1', name: 'a', input: null, value }] })
    const kept = new Kept(50, 300)
    const id = kept.put(run('one'))
    expect(kept.take(id)?.run).toEqual(run('one'))
    expect(kept.take(id)).toBeUndefined()
    const [first, second] = [kept.put(run('x'.repeat(100))), kept.put(run('y'.repeat(200)))]
    expect(kept.take(first)).toBeUndefined()
    expect(kept.take(second)?.run).toEqual(run('y'.repeat(200)))
    const old = kept.put(run('old'))
    await Bun.sleep(60)
    expect(kept.take(old)).toBeUndefined()
  })
})

test('with --yes nothing asks, also not for replacing a file', async () => {
  const at = await mkdtemp(join(tmpdir(), 'mcp-sandbox-'))
  open.push({ close: () => rm(at, { recursive: true, force: true }) })
  await writeFile(join(at, 'a.txt'), 'old')
  const code = `export default async () => await tools.files.write({ path: 'a.txt', text: 'new', replace: true })`
  const replaced = async (...flags: string[]) => {
    // One that can't be asked.
    const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } })
    const args = [join(import.meta.dir, '../src/cli.ts'), '--programs', '--files', at, ...flags]
    await client.connect(new StdioClientTransport({ command: 'bun', args, stderr: 'ignore' }))
    open.push(client)
    await client.callTool({ name: 'run_program', arguments: { code } }).catch(() => undefined)
    return Bun.file(join(at, 'a.txt')).text()
  }
  expect(await replaced()).toBe('old')
  expect(await replaced('--yes')).toBe('new')
}, 20_000)

describe('pictures over MCP', () => {
  let original: string
  let calls = 0
  async function camera() {
    const { default: sharp } = await import('sharp')
    const bytes = Buffer.alloc(500 * 320 * 3)
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 113 + (i >> 10)) % 256
    original = await sharp(bytes, { raw: { width: 500, height: 320, channels: 3 } })
      .png()
      .toBuffer()
      .then((buffer) => buffer.toString('base64'))
    expect(original.length).toBeGreaterThan(3000)
    calls = 0
    return connect(() => {
      const camera = new McpServer({ name: 'camera', version: '1' })
      const annotations = { readOnlyHint: true }
      const picture = { type: 'image' as const, mimeType: 'image/png', data: original }
      camera.registerTool('take', { annotations }, async () => {
        calls++
        if (calls === 1) return { content: [picture] }
        const background = { r: calls * 25, g: 100, b: 80 }
        const bytes = await sharp({ create: { width: 500, height: 320, channels: 3, background } })
          .png()
          .toBuffer()
        return { content: [{ ...picture, data: bytes.toString('base64') }] }
      })
      camera.registerTool('mixed', { annotations }, () => ({
        content: [{ type: 'text', text: 'a' }, picture, { type: 'text', text: 'b' }],
        structuredContent: { source: 'camera', copy: picture },
      }))
      camera.registerTool(
        'check',
        {
          inputSchema: fromJsonSchema<{ item: typeof picture }>({
            type: 'object',
            properties: { item: { type: 'object' } },
          }),
        },
        ({ item }) => ({
          content: [
            {
              type: 'text',
              text: JSON.stringify(item.type === 'image' && item.mimeType === 'image/png' && item.data === original),
            },
          ],
        }),
      )
      return camera
    })
  }
  test('eight photographs become six pictures on one sheet and a sentence', async () => {
    const { client } = await sandboxWith({ programs: true, clients: { camera: await camera() }, most: 3000 })
    const code = `export default async () => {
      const pictures=[]
      for(let i=0;i<8;i++)pictures.push(await tools.camera.take())
      return [await sheet(pictures.slice(1,7), {title:'Six <views> & more',columns:3}), 'I left out the first and last.']
    }`
    const result = await client.callTool({ name: 'run_program', arguments: { code } })
    expect(result.isError).toBeFalsy()
    expect(calls).toBe(8)
    expect(result.content).toMatchObject([{ type: 'image' }, { type: 'text', text: 'I left out the first and last.' }])
    const image = result.content[0]!
    if (image.type !== 'image') throw Error('missing sheet')
    const { default: sharp } = await import('sharp')
    const {
      data,
      info: { width, height, channels },
    } = await sharp(Buffer.from(image.data, 'base64')).raw().toBuffer({ resolveWithObject: true })
    const plan = planSheet(Array(6).fill({ width: 500, height: 320 }), { title: 'Six <views> & more', columns: 3 })[0]!
    expect([width, height]).toEqual([plan.width, plan.height])
    // Sample the middle of each cell to check exactly which six photographs arrived.
    const reds = plan.cells.map((cell) => {
      const x = cell.x + Math.floor(cell.width / 2)
      const y = cell.y + Math.floor(cell.height / 2)
      return data[(y * width + x) * channels]
    })
    expect(reds).toEqual([50, 75, 100, 125, 150, 175])
    expect(result.structuredContent).toMatchObject({
      result: [{ width, height, mimeType: image.mimeType }, 'I left out the first and last.'],
    })
    expect(JSON.stringify(result.structuredContent)).not.toContain('data')
  }, 15000)

  for (const state of ['here', 'client'] as const)
    test(`show, ask and send the original after confirmation with state ${state}`, async () => {
      const asked: string[] = []
      const { client } = await sandboxWith(
        { programs: true, clients: { camera: await camera() }, most: 3000, state },
        ({ message }) => {
          asked.push(message)
          return { action: 'accept' }
        },
      )
      const code = `export default async()=>{
      const photo=await tools.camera.take()
      const display=show(photo)
      const mixed=await tools.camera.mixed()
      display.update(mixed.content)
      await ask('Continue?')
      if(!await tools.camera.check({item:photo}))throw Error('wrong bytes')
      return [mixed.structuredContent.source,mixed.structuredContent.copy,'done']
    }`
      const result = await client.callTool({ name: 'run_program', arguments: { code } })
      expect(result.content).toMatchObject([
        { text: 'a' },
        { type: 'image', data: original },
        { text: 'b' },
        { text: 'camera' },
        { type: 'image', data: original },
        { text: 'done' },
      ])
      expect(asked).toHaveLength(2)
      expect(asked[1]).toContain('picture')
      expect(asked[1]).not.toContain(original)
      expect(calls).toBe(1)
      expect(JSON.stringify(result.structuredContent)).not.toContain(original)
    }, 15000)
})
