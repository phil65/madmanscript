/** The tools and events of other MCP servers, as what a program finds in `tools`. */
import type { CallToolResult, Client, Tool as McpTool } from '@modelcontextprotocol/client'
import type { EventsClientExtension } from '@modelcontextprotocol/client/ext/events'
import { fail, type Tool, type Tools } from 'madmanscript'
import { argumentsOf, received } from './images.js'
import { fits } from './policy.js'

export interface ClientWith {
  client: Client
  /** The events extension that the client has: for `next_event`. */
  events?: EventsClientExtension
  /** Names of tools that always wait for a yes, whatever they say of themselves; `send_*` for all that begin like that. */
  ask?: readonly string[]
}
/** A client that is connected. */
export type Upstream = Client | ClientWith

export interface UpstreamTool {
  /** As a program writes it, behind `tools.`: `github.list_issues`. */
  name: string
  tool: McpTool
  /** Whether a call waits for the user's yes, for one that knows better than its labels. */
  asks?: (input: unknown) => boolean
}
export interface Upstreams {
  tools: Tools
  list: UpstreamTool[]
}

const textIn = (content: CallToolResult['content']) =>
  content.flatMap((one) => (one.type === 'text' ? [one.text] : [])).join('\n')

/** What a program wants to have: data if there are any, else the text, and all of it only when it is something else. */
function valueOf({ content = [] }: CallToolResult): unknown {
  if (!content.length || content.some(({ type }) => type !== 'text')) return content
  const text = textIn(content)
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

async function allTools(client: Client): Promise<McpTool[]> {
  const all: McpTool[] = []
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor ? { cursor } : {})
    all.push(...page.tools)
    cursor = page.nextCursor
  } while (cursor)
  return all
}

interface NextEvent {
  name: string
  arguments?: Record<string, unknown>
  /** The event before, to miss nothing in between. */
  after?: { eventId?: string; cursor?: string | null }
}
/** The next event of a type. Its cursor is in the answer, and so in what is saved of the run. */
async function nextEvent(events: EventsClientExtension, { name, arguments: given = {}, after }: NextEvent) {
  const cursor = after?.cursor
  const subscription = await events.subscribe({ name, arguments: given, ...(cursor && { cursor }) })
  for await (const { eventId, data, timestamp } of subscription) {
    // It may begin with the one that was there last.
    if (eventId !== after?.eventId) return { name, eventId, data, timestamp, cursor: subscription.cursor }
  }
  throw fail(`${name}: the server ended the subscription`)
}

export async function upstreamsOf(clients: Readonly<Record<string, Upstream>>): Promise<Upstreams> {
  const list: UpstreamTool[] = []
  const groups = Object.entries(clients).map(async ([server, given]) => {
    const { client, events, ask = [] }: ClientWith = 'client' in given ? given : { client: given }
    const all = await allTools(client)
    // Who wrote it relies on it: a wrong name must not go unseen.
    const unknown = ask.find((pattern) => !all.some((tool) => fits(pattern, tool.name)))
    if (unknown !== undefined)
      throw new Error(`ask: ${server} has no tool "${unknown}"; it has ${all.map(({ name }) => name).join(', ')}`)
    const own: Record<string, Tool> = {}
    for (const tool of all) {
      const always = ask.some((pattern) => fits(pattern, tool.name))
      list.push({ name: `${server}.${tool.name}`, tool, ...(always && { asks: () => true }) })
      own[tool.name] = async (input: Record<string, unknown> | undefined, { pictures }) => {
        const result = (await client.callTool({
          name: tool.name,
          arguments: argumentsOf(input ?? {}, pictures),
        })) as CallToolResult
        if (result.isError) throw fail(textIn(result.content) || `${server}.${tool.name} failed`)
        if (result.structuredContent !== undefined || result.content?.some((block) => block.type === 'image'))
          return received(result, pictures)
        return valueOf(result)
      }
    }
    if (events) own.next_event = (input: NextEvent) => nextEvent(events, input)
    return [server, own] as const
  })
  return { tools: Object.fromEntries(await Promise.all(groups)), list }
}
