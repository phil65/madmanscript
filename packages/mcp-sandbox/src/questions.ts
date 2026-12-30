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

const messageOf = (open: Open) =>
  open.type === 'ask' ? open.message : `Call ${open.name} with ${JSON.stringify(open.input)}?`

/** `faults`: what was wrong with the answer before. */
export function questionOf(open: Open, faults: readonly AnswerFault[] = []): Question {
  const message = [messageOf(open), ...faults.map((fault) => `(${fault.message})`)].join('\n')
  // The fields of `ask` are what MCP allows here; only its types are written another way.
  const schema = open.type === 'ask' ? open.schema : { type: 'object', properties: {} }
  return { method: 'elicitation/create', params: { mode: 'form', message, requestedSchema: schema as Schema } }
}

/** What is wrong with it; then the question stays open. */
export function give(run: FileRun, { id }: Open, { action, content }: Reply): AnswerFault[] {
  if (action === 'accept') return run.answer(id, content ?? {})
  run.decline(id)
  return []
}
