/** The tools and events of other MCP servers, as what a program finds in `tools`. */
import type { CallToolResult, Client, Tool as McpTool } from '@modelcontextprotocol/client'
import type { EventsClientExtension } from '@modelcontextprotocol/client/ext/events'
import { fail, type Tools } from 'madmanscript'

/** A client that is connected, and its events extension if it has one. */
export type Upstream = Client | { client: Client; events: EventsClientExtension }

export interface UpstreamTool {
  /** As a program writes it, behind `tools.`: `github.list_issues`. */
  name: string
  tool: McpTool
  /** Whoever set it up has said yes for good: no call of it waits. */
  free?: true
}
export interface Upstreams {
  tools: Tools
  list: UpstreamTool[]
}

const textIn = (content: CallToolResult['content']) =>
  content.flatMap((one) => (one.type === 'text' ? [one.text] : [])).join('\n')

/** What a program wants to have: data if there are any, else the text, and all of it only when it is something else. */
function valueOf({ structuredContent, content = [] }: CallToolResult): unknown {
  if (structuredContent !== undefined) return structuredContent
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
    const { client, events } = 'client' in given ? given : { client: given, events: undefined }
    const own: Record<string, (input: never) => unknown> = {}
    for (const tool of await allTools(client)) {
      list.push({ name: `${server}.${tool.name}`, tool })
      own[tool.name] = async (input: Record<string, unknown> | undefined) => {
        const result = (await client.callTool({ name: tool.name, arguments: input ?? {} })) as CallToolResult
        if (result.isError) throw fail(textIn(result.content) || `${server}.${tool.name} failed`)
        return valueOf(result)
      }
    }
    if (events) own.next_event = (input: NextEvent) => nextEvent(events, input)
    return [server, own] as const
  })
  return { tools: Object.fromEntries(await Promise.all(groups)), list }
}
