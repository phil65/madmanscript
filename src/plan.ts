/** A graph as it is written: plain data, as JSON. */
import type { OptionValues } from './options.js'
import type { Ports } from './ports.js'
import { isRecord } from './words.js'

/** What stands in place of a value: `{ from: 'layout.plots' }`, or `{ from: 'input.width' }` for what the graph is given. */
export interface From {
  from: string
}
export interface GraphNode {
  /** By its name in `files`. */
  file: string
  set?: OptionValues
  /** Each a value as it is, or a `From`. */
  input?: Readonly<Record<string, unknown>>
  /** An input that is given a list: the file runs once for each item, and all it gives become lists. */
  each?: string
  /** A field of the item that its seed goes by, instead of its place in the list. */
  by?: string
}
export interface GraphPlan {
  input?: Ports
  nodes: Readonly<Record<string, GraphNode>>
  /** `{ picture: 'village.svg' }` */
  gives: Readonly<Record<string, string>>
}
export const isFrom = (value: unknown): value is From =>
  isRecord(value) && Object.keys(value).join() === 'from' && typeof value.from === 'string'
export const partsOf = (from: string): [node: string, port: string] => {
  const dot = from.indexOf('.')
  return dot < 0 ? [from, ''] : [from.slice(0, dot), from.slice(dot + 1)]
}
/** The nodes that one takes something from. */
export const needsOf = (node: GraphNode): string[] => [
  ...new Set(Object.values(node.input ?? {}).flatMap((one) => (isFrom(one) ? [partsOf(one.from)[0]] : []))),
]
