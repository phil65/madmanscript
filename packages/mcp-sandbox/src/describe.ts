/** How an agent hears of the tools a program can call. */
import type { UpstreamTool } from './upstream.js'

/** Letters of the schemas in the description of `run_program`, and of the names when these are too many. */
const DESCRIBED = 20_000
const NAMED = 10_000
/** Tools in one answer of `find_tools`. */
const FOUND = 15

/** A tool, and whether every call of it waits for a yes. */
export interface Described extends UpstreamTool {
  waits: boolean
}
export const ASKS = '[asks the user first]'

/** One line: how it is called, what for, what comes back, and whether somebody has to say yes. */
function lineOf({ name, tool, waits }: Described): string {
  // An agent that doesn't know what comes back spends a first program on finding out.
  const gives = tool.outputSchema ? ` Gives ${JSON.stringify(tool.outputSchema)}` : ''
  return `- tools.${name}(${JSON.stringify(tool.inputSchema)}): ${tool.description ?? ''}${gives}${waits ? ` ${ASKS}` : ''}`
}

/** `complete`: it has all there is to know, so nobody has to look for more. */
export function toolsText(list: readonly Described[]): { text: string; complete: boolean } {
  if (!list.length) return { text: 'No tools are connected.', complete: true }
  const all = list.map(lineOf).join('\n')
  if (all.length <= DESCRIBED) return { text: `Tools, with the schema of their one argument:\n${all}`, complete: true }
  const names = list.map(({ name }) => name).join(', ')
  const count = new Map<string, number>()
  for (const { name } of list) {
    const server = name.split('.')[0]!
    count.set(server, (count.get(server) ?? 0) + 1)
  }
  const servers = [...count].map(([server, own]) => `tools.${server} (${own})`).join(', ')
  const which = names.length <= NAMED ? names : servers
  return { text: `Tools: ${which}. Ask find_tools for how to call one before you use it.`, complete: false }
}

/** Those that have the most of the words, in the name before the description; of a whole server by its name. */
export function findTools(list: readonly Described[], query: string): string {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  const scored = list
    .map((one) => {
      const [name, about] = [one.name.toLowerCase(), (one.tool.description ?? '').toLowerCase()]
      const score = words.reduce((sum, word) => sum + (name.includes(word) ? 3 : about.includes(word) ? 1 : 0), 0)
      return { one, score }
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
  if (!scored.length) return `Nothing fits "${query}". ${toolsText(list).text}`
  const more = scored.length - FOUND
  const rest =
    more > 0
      ? `\n… and ${more} more: ${scored
          .slice(FOUND)
          .map(({ one }) => one.name)
          .join(', ')}`
      : ''
  return (
    scored
      .slice(0, FOUND)
      .map(({ one }) => lineOf(one))
      .join('\n') + rest
  )
}
