/**
 * What a file takes and gives, by name: `export const input` and `export const gives`. The fields of `fields.ts`, with what
 * data needs beside them: objects, lists of anything, and kinds, whose check is the host's.
 */
import { ABOUT, type About, type Field, mustBe, oddKey, quoted, wrongField } from './fields.js'
import { closest, got, isRecord } from './words.js'

export type Port =
  | Field
  | (About & { type: 'object'; properties: Ports; default?: Readonly<Record<string, unknown>> })
  | (About & { type: 'array'; items: Port; default?: readonly unknown[] })
  /** A name for what no schema can say. */
  | (About & { kind: string; default?: undefined })
export type Ports = Readonly<Record<string, Port>>
/** What is wrong with a value of a kind, by the name of the kind; an empty list when nothing is. */
export type Kinds = Readonly<Record<string, (value: unknown) => readonly string[]>>

const LIKE = "{ width: { type: 'number', minimum: 1 } }"
const TYPES = ['string', 'number', 'integer', 'boolean', 'array', 'object']

function wrongPort(port: unknown, kinds: Kinds): string | undefined {
  if (!isRecord(port)) return `must be like { type: 'number', minimum: 1 }, got ${got(port)}`
  if ('kind' in port) {
    const { kind } = port
    if (typeof kind === 'string' && Object.hasOwn(kinds, kind))
      return oddKey(port, ['kind', 'title', 'description', 'optional'])
    const all = Object.keys(kinds)
    return `nobody here knows the kind ${got(kind)}: ${all.length ? `there is ${quoted(all)}` : 'the host has none. Say with type what it is'}`
  }
  if (!TYPES.includes(port.type as string))
    return `type must be ${quoted(TYPES)}, or write { kind: '…' } for one of the host's, got ${got(port.type)}`
  if (port.type !== 'object' && port.type !== 'array') return wrongField(port)
  if ('required' in port) return "there is no required: write optional: true in what may be missing, the rest isn't"
  const inside = port.type === 'object' ? 'properties' : 'items'
  const wrong =
    oddKey(port, [...ABOUT, inside]) ??
    (inside === 'items' ? wrongPort(port.items, kinds) : wrongPorts(port.properties, kinds)?.message)
  if (wrong) return `${inside}: ${wrong}`
  if (port.default === undefined) return undefined
  const { faults } = checked({ default: port as unknown as Port }, { default: port.default }, { kinds, strict: true })
  return faults[0]?.message
}

/** The first thing that is wrong with ports as they are declared, and with which. */
export function wrongPorts(ports: unknown, kinds: Kinds): { message: string; name?: string } | undefined {
  if (!isRecord(ports)) return { message: `must be like ${LIKE}, got ${got(ports)}` }
  if (typeof ports.type === 'string')
    return { message: `has only the fields by their names, no type and properties around them: ${LIKE}` }
  for (const [name, port] of Object.entries(ports)) {
    const wrong = wrongPort(port, kinds)
    if (wrong) return { name, message: `${name}: ${wrong}` }
  }
  return undefined
}

export interface PortFault {
  /** The port, not the field in it. */
  port?: string
  message: string
}
interface Checking {
  /** Without them values of a kind are taken as they are. */
  kinds?: Kinds
  /** Fields inside that nobody declared are wrong; else they are left out. */
  strict?: boolean
}

/** A value by its ports, with the defaults filled in, and all that is wrong with it. What is null is missing. */
export function checked(ports: Ports, given: unknown, { kinds, strict = false }: Checking) {
  const faults: PortFault[] = []
  const object = (all: Ports, value: Record<string, unknown>, path: string, exact: boolean, own?: string) => {
    for (const name of exact ? Object.keys(value) : []) {
      if (Object.hasOwn(all, name)) continue
      const [like] = closest(name, Object.keys(all), 1)
      const instead = like ? `did you mean "${like}"?` : `there is ${quoted(Object.keys(all)) || 'nothing'}`
      faults.push({ port: own ?? name, message: `${path}${name} isn't declared; ${instead}` })
    }
    const found: Record<string, unknown> = {}
    for (const [name, port] of Object.entries(all)) {
      const one = (Object.hasOwn(value, name) ? value[name] : undefined) ?? port.default
      if (one !== undefined) found[name] = inside(port, one, path + name, own ?? name)
      else if (!port.optional) faults.push({ port: own ?? name, message: `${path}${name} is missing` })
    }
    return found
  }
  const inside = (port: Port, value: unknown, path: string, own: string): unknown => {
    const wrong = (must: string) => {
      faults.push({ port: own, message: `${path} must be ${must}, got ${got(value)}` })
      return value
    }
    if ('kind' in port) {
      for (const message of kinds?.[port.kind]?.(value) ?? [])
        faults.push({ port: own, message: `${path} is no ${port.kind}: ${message}` })
      return value
    }
    if (port.type === 'object')
      return isRecord(value) ? object(port.properties, value, `${path}.`, strict, own) : wrong('an object')
    if (port.type === 'array') {
      if (!Array.isArray(value)) return wrong('a list')
      const items: Port = port.items
      return value.map((given: unknown, i) => {
        const one = given ?? items.default ?? null
        if (one !== null) return inside(items, one, `${path}[${i}]`, own)
        if (!items.optional) faults.push({ port: own, message: `${path}[${i}] is missing` })
        return null
      })
    }
    const must = mustBe(port, value)
    return must ? wrong(must) : value
  }
  if (!isRecord(given)) return { value: {}, faults: [{ message: `it must be an object, got ${got(given)}` }] }
  return { value: object(ports, given, '', true), faults }
}
