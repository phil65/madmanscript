/** Files as MCP tools: `trip.ask.ts` is the tool `trip`. */
import {
  type Answer,
  answerFor,
  askSchemaOf,
  type Fields,
  type FileOptions,
  type OpenFile,
  openFile,
  type OptionValues,
  wrongFields,
} from 'madmanscript'

export interface FileTool {
  name: string
  title?: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required: string[] }
  /** It changes nothing: `meta.readOnly`. */
  readOnly: boolean
  /** It may take long, so it becomes a task where the client knows these: `meta.long`. */
  long: boolean
  /** Which tools of others it wants: `meta.needs`. */
  needs: readonly string[]
  file: OpenFile
  /** What the caller gave, apart: what the file asks for as its input, and what it lets one set. */
  read(given: Readonly<Record<string, unknown>>): { input: Answer; set: OptionValues; faults: string[] }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Throws an error with all that is wrong with it, for whoever wrote the file. */
export async function fileTool(path: string, text: string, limits: FileOptions): Promise<FileTool> {
  const file = await openFile(text, { ...limits, exports: ['input'] })
  const meta = isRecord(file.meta) ? file.meta : {}
  const declared = file.constants.input ?? {}
  const wrong = wrongFields(declared)
  if (wrong) throw new Error(`input: ${wrong}`)
  const fields = declared as Fields
  const twice = Object.keys(fields).find((name) => Object.hasOwn(file.options, name))
  if (twice) throw new Error(`"${twice}" is in input and in options: a caller could not say which one is meant`)
  if (typeof meta.about !== 'string') throw new Error("a tool needs export const meta = { about: 'what it does' }")
  const schema = askSchemaOf(fields)
  return {
    name: path.split('/').at(-1)!.split('.')[0]!,
    ...(typeof meta.title === 'string' && { title: meta.title }),
    description: meta.about,
    inputSchema: { ...schema, properties: { ...schema.properties, ...file.schema.properties } },
    readOnly: meta.readOnly === true,
    long: meta.long === true,
    needs: Array.isArray(meta.needs) ? meta.needs.map(String) : [],
    file,
    read: (given) => {
      const entries = Object.entries(given)
      const isSet = ([name]: [string, unknown]) => Object.hasOwn(file.options, name)
      const { answer, faults } = answerFor(fields, Object.fromEntries(entries.filter((one) => !isSet(one))))
      const set = Object.fromEntries(entries.filter(isSet)) as OptionValues
      return { input: answer, set, faults: faults.map(({ message }) => message) }
    },
  }
}
