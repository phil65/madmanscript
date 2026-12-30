/** What a run waits for, as MCP asks it (`elicitation/create`), and the answers back into the run. */
import type { AnswerFault, FileRun, Open } from 'madmanscript'

export interface Question {
  method: 'elicitation/create'
  params: { mode: 'form'; message: string; requestedSchema: Schema }
}
type Schema = { type: 'object'; properties: Record<string, never>; required?: string[] }
export interface Reply {
  action: string
  content?: unknown
}

/** Letters of an input that somebody shall say yes to. */
const SHOWN = 1000
function messageOf(open: Open): string {
  if (open.type === 'ask') return open.message
  const input = JSON.stringify(open.input)
  const shown = input.length > SHOWN ? `${input.slice(0, SHOWN)} … (${input.length} letters in all)` : input
  return `Call ${open.name} with ${shown}?`
}

/** `faults`: what was wrong with the answer before. */
export function questionOf(open: Open, faults: readonly AnswerFault[] = []): Question {
  const message = [messageOf(open), ...faults.map((fault) => `(${fault.message})`)].join('\n')
  // The fields of `ask` are what MCP allows here; only its types are written another way.
  const schema = open.type === 'ask' ? open.schema : { type: 'object', properties: {} }
  return { method: 'elicitation/create', params: { mode: 'form', message, requestedSchema: schema as Schema } }
}

/** What is wrong with it; then the question stays open. */
export function give(run: FileRun, open: Open, { action, content }: Reply): AnswerFault[] {
  const { id } = open
  // Where nothing was asked for, a yes is a yes, whatever a client sends along.
  const isYes = open.type === 'call' || !Object.keys(open.fields).length
  if (action === 'accept') return run.answer(id, isYes ? {} : (content ?? {}))
  run.decline(id)
  return []
}
