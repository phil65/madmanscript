/**
 * What a program asks for, by name: the part of JSON Schema that MCP takes for its questions (`elicitation/create`), so
 * that a page, a terminal, an MCP client and an agent can all answer. Unlike `options` they may be free texts, and need
 * no default.
 */
import { closest, got, isRecord, joined } from './words.js'

export interface About {
  title?: string
  /** One line for whoever answers. */
  description?: string
  /** It may be left out. */
  optional?: boolean
}
export type Field = About &
  (
    | { type: 'string'; minLength?: number; maxLength?: number; format?: 'date' | 'email' | 'uri'; default?: string }
    | { type: 'string'; enum: readonly string[]; default?: string }
    | { type: 'number' | 'integer'; minimum?: number; maximum?: number; default?: number }
    | { type: 'boolean'; default?: boolean }
    /** Any of these. */
    | { type: 'array'; items: { type: 'string'; enum: readonly string[] }; default?: readonly string[] }
  )
export type Fields = Readonly<Record<string, Field>>

/** The same as a JSON Schema. */
export interface AskSchema {
  type: 'object'
  properties: Record<string, Omit<Field, 'optional'>>
  required: string[]
}
export const askSchemaOf = (fields: Fields): AskSchema => ({
  type: 'object',
  properties: Object.fromEntries(Object.entries(fields).map(([name, { optional: _, ...field }]) => [name, field])),
  required: Object.keys(fields).filter((name) => !fields[name]!.optional),
})

export type Answer = Record<string, string | number | boolean | string[]>
/** What is wrong with an answer, field by field. */
export interface AnswerFault {
  field?: string
  message: string
}

const LIKE = "{ days: { type: 'integer', minimum: 1, default: 30 } }"
const KNOWN: Record<string, readonly string[]> = {
  string: ['minLength', 'maxLength', 'format', 'enum'],
  number: ['minimum', 'maximum'],
  integer: ['minimum', 'maximum'],
  boolean: [],
  array: ['items'],
}
export const ABOUT = ['type', 'title', 'description', 'optional', 'default']
const FORMATS: Record<string, { is: RegExp; like: string }> = {
  date: { is: /^\d{4}-\d\d-\d\d$/, like: 'a date like 2026-12-30' },
  email: { is: /^[^\s@]+@[^\s@]+$/, like: 'an email address' },
  uri: { is: /^[a-z][a-z\d+.-]*:\S+$/i, like: 'an address like https://example.com' },
}
export const quoted = (texts: readonly string[]) => joined(texts.map((one) => JSON.stringify(one)))
const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((one) => typeof one === 'string')

/** What a value of a field must be, if it isn't. */
export function mustBe(field: Field, value: unknown): string | undefined {
  if (field.type === 'boolean') return typeof value === 'boolean' ? undefined : 'true or false'
  if (field.type === 'array') {
    const { enum: all } = field.items
    return Array.isArray(value) && value.every((one) => all.includes(one as string))
      ? undefined
      : `a list with any of ${quoted(all)}`
  }
  if (field.type === 'string') {
    if ('enum' in field) return field.enum.includes(value as string) ? undefined : quoted(field.enum)
    const { minLength = 0, maxLength = Infinity, format } = field
    if (typeof value !== 'string') return 'a text'
    if (value.length < minLength) return `a text of at least ${minLength} letters`
    if (value.length > maxLength) return `a text of at most ${maxLength} letters`
    return format === undefined || FORMATS[format]!.is.test(value) ? undefined : FORMATS[format]!.like
  }
  const { type, minimum = -Infinity, maximum = Infinity } = field
  const fits = type === 'integer' ? Number.isInteger(value) : Number.isFinite(value)
  if (fits && (value as number) >= minimum && (value as number) <= maximum) return undefined
  const from = minimum === -Infinity ? '' : ` from ${minimum}`
  return `${type === 'integer' ? 'a whole number' : 'a number'}${from}${maximum === Infinity ? '' : ` up to ${maximum}`}`
}

/** What is wrong with keys that a schema doesn't have. */
export function oddKey(schema: object, known: readonly string[]): string | undefined {
  const odd = Object.keys(schema).find((key) => !known.includes(key))
  if (odd === undefined) return undefined
  const [like] = closest(odd, known, 1)
  return `nothing is called ${got(odd)} here; ${like ? `did you mean "${like}"?` : `there is ${joined(known)}`}`
}

/** The first thing that is wrong with one field. */
export function wrongField(field: unknown): string | undefined {
  if (!isRecord(field)) return `must be like ${LIKE}, got ${got(field)}`
  const own = typeof field.type === 'string' && Object.hasOwn(KNOWN, field.type) ? KNOWN[field.type]! : undefined
  if (!own) return `type must be ${quoted(Object.keys(KNOWN))}, got ${got(field.type)}`
  const odd = oddKey(field, [...ABOUT, ...own])
  if (odd) return odd
  if (field.enum !== undefined && !isTexts(field.enum)) return 'enum must be a list of texts'
  if (field.type === 'array' && !(isRecord(field.items) && isTexts(field.items.enum)))
    return "items must be like { type: 'string', enum: ['a', 'b'] }"
  if (field.format !== undefined && !Object.hasOwn(FORMATS, String(field.format)))
    return `format must be ${quoted(Object.keys(FORMATS))}, got ${got(field.format)}`
  const must = field.default === undefined ? undefined : mustBe(field as unknown as Field, field.default)
  return must && `default must be ${must}, got ${got(field.default)}`
}

/** The first thing that is wrong with what a program asks for. */
export function wrongFields(value: unknown): string | undefined {
  if (!isRecord(value)) return `what is asked for must be like ${LIKE}, got ${got(value)}`
  if (value.type === 'object' && isRecord(value.properties))
    return `write only the fields by their names, no type and properties around them: ${LIKE}`
  for (const [name, field] of Object.entries(value)) {
    const wrong = wrongField(field)
    if (wrong) return `field ${got(name)}: ${wrong}`
  }
  return undefined
}

/** An answer with the defaults filled in, or what is wrong with it. */
export function answerFor(fields: Fields, given: unknown = {}): { answer: Answer; faults: AnswerFault[] } {
  if (!isRecord(given))
    return { answer: {}, faults: [{ message: `the answer must be fields by name, got ${got(given)}` }] }
  const names = Object.keys(fields)
  const faults: AnswerFault[] = Object.keys(given)
    .filter((name) => !Object.hasOwn(fields, name))
    .map((name) => ({ field: name, message: `nobody asked for ${got(name)}: there is ${joined(names) || 'no field'}` }))
  const answer: Answer = {}
  for (const [name, field] of Object.entries(fields)) {
    const value = (Object.hasOwn(given, name) ? given[name] : undefined) ?? field.default
    if (value === undefined) {
      if (!field.optional) faults.push({ field: name, message: `${name} is missing` })
      continue
    }
    const must = mustBe(field, value)
    if (must) faults.push({ field: name, message: `${name} must be ${must}, got ${got(value)}` })
    else answer[name] = value as Answer[string]
  }
  return { answer, faults }
}
