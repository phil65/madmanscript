/** Whether what one port gives another one takes, told by their schemas alone. */
import { mustBe, quoted } from './fields.js'
import type { Port } from './ports.js'
import { got } from './words.js'

/** `maybe`: only the value shows it, so it is checked while running. `why` says where and what for all but `yes`. */
export interface Fit {
  fits: 'yes' | 'maybe' | 'no'
  why?: string
}

const YES: Fit = { fits: 'yes' }
/** The first `no`, or else the first `maybe`. */
const worst = (all: readonly Fit[]): Fit =>
  all.find(({ fits }) => fits === 'no') ?? all.find(({ fits }) => fits === 'maybe') ?? YES

const kindOf = (port: Port) => ('kind' in port ? port.kind : port.type)
const span = ([from, to]: readonly [number, number]) =>
  from === -Infinity && to === Infinity
    ? 'of any size'
    : `${from === -Infinity ? '' : `from ${from} `}${to === Infinity ? 'up' : `to ${to}`}`

function within(from: readonly [number, number], to: readonly [number, number], what: string, path: string): Fit {
  if (from[0] >= to[0] && from[1] <= to[1]) return YES
  const fits = from[0] > to[1] || from[1] < to[0] ? 'no' : 'maybe'
  return { fits, why: `${path}${what} ${span(from)}, but ${span(to)} is taken` }
}

/** `yes` is a promise, and `no` as well, but for empty lists; whatever isn't sure is `maybe`. */
export const fits = (from: Port, to: Port): Fit => fitting(from, to, '')

function fitting(from: Port, to: Port, path: string): Fit {
  const missing = from.optional && from.default === undefined && !to.optional && to.default === undefined
  return worst([
    missing ? { fits: 'maybe', why: `${path}it may be missing, but it is needed` } : YES,
    valueFits(from, to, path),
  ])
}

function valueFits(from: Port, to: Port, path: string): Fit {
  const [is, wants] = [kindOf(from), kindOf(to)]
  const other = `${path}it is ${got(is)}, but ${got(wants)} is taken`
  // A name is a promise that no schema can make: whoever gives such a thing has to say so.
  if ('kind' in from || 'kind' in to)
    return 'kind' in from === 'kind' in to && is === wants ? YES : { fits: 'no', why: other }
  if (from.type === 'object' && to.type === 'object')
    return worst(
      Object.entries(to.properties).map(([name, port]): Fit => {
        const own = Object.hasOwn(from.properties, name) ? from.properties[name] : undefined
        if (own) return fitting(own, port, `${path}${name}: `)
        if (port.optional || port.default !== undefined) return YES
        return { fits: 'no', why: `${path}it has no ${name}, only ${quoted(Object.keys(from.properties))}` }
      }),
    )
  if (from.type === 'array' && to.type === 'array') return fitting(from.items, to.items, `${path}each: `)
  if (from.type === 'string' && to.type === 'string') return textFits(from, to, path)
  if ((from.type === 'number' || from.type === 'integer') && (to.type === 'number' || to.type === 'integer')) {
    const range = ({ minimum = -Infinity, maximum = Infinity }) => [minimum, maximum] as const
    const inside = within(range(from), range(to), 'numbers', path)
    const broken = from.type === 'number' && to.type === 'integer'
    return worst([inside, broken ? { fits: 'maybe', why: `${path}not every number is a whole one` } : YES])
  }
  return is === wants ? YES : { fits: 'no', why: other }
}

type Text = Extract<Port, { type: 'string' }>
function textFits(from: Text, to: Text, path: string): Fit {
  // One side is a list of texts: try them all.
  const texts = 'enum' in from ? from.enum : 'enum' in to ? to.enum : undefined
  if (texts) {
    const odd = texts.filter((one) => mustBe('enum' in from ? to : from, one))
    if (odd.length === texts.length)
      return { fits: 'no', why: `${path}none of ${quoted(texts)} is ${'enum' in from ? 'taken' : 'ever given'}` }
    if ('enum' in from && !odd.length) return YES
    return {
      fits: 'maybe',
      why: `${path}${'enum' in from ? `${quoted(odd)} isn't` : `only ${quoted(texts)} is`} taken`,
    }
  }
  if ('enum' in from || 'enum' in to) return YES
  const range = ({ minLength = 0, maxLength = Infinity }) => [minLength, maxLength] as const
  const format: Fit =
    to.format === undefined || to.format === from.format
      ? YES
      : { fits: 'maybe', why: `${path}not every text is a valid ${to.format}` }
  return worst([within(range(from), range(to), 'lengths', path), format])
}
