/**
 * The options of a program: what it may declare as `export const options`, and what may be set. A host makes a slider, a
 * list or a switch of each.
 */
import { closest, got, isRecord, joined } from './words.js'

/** Says what a value must be, or nothing when it is fine. */
type Test = (value: unknown) => string | undefined

const boolean: Test = (v) => (typeof v === 'boolean' ? undefined : 'true or false')
const number =
  (min: number, max: number): Test =>
  (v) =>
    typeof v === 'number' && v >= min && v <= max ? undefined : `a number from ${min} to ${max}`
const integer =
  (min: number, max: number): Test =>
  (v) =>
    Number.isInteger(v) && (v as number) >= min && (v as number) <= max
      ? undefined
      : `a whole number from ${min} to ${max}`

interface About {
  title?: string
  /** One line for whoever sets it. */
  description?: string
  /** The name in a look that it also takes, where its own is another: `'wood'` for `legs`. */
  look?: string
}
/** One thing that can be set, as a small part of JSON Schema. It always has a default. */
export type Option = About &
  (
    | {
        type: 'number' | 'integer'
        minimum: number
        maximum: number
        /** Every value is a multiple of it, the two ends as well. */
        multipleOf?: number
        default: number
      }
    | { type: 'string'; enum: readonly string[]; default: string }
    /** `#rrggbb` */
    | { type: 'string'; format: 'color'; default: string }
    /** One of these texts, or any `#rrggbb`. */
    | { type: 'string'; anyOf: readonly [{ enum: readonly string[] }, { format: 'color' }]; default: string }
    | { type: 'boolean'; default: boolean }
  )
/** What a program has to set, by name. */
export type Options = Readonly<Record<string, Option>>
/**
 * Fields of a host's own that an option may have, such as `axis`. Each says what is wrong with its value, or nothing. It sees
 * the option and all the others, those that are wrong in themselves left out: for what only one of them may have.
 */
export type OptionFields = Readonly<
  Record<string, (value: unknown, of: { name: string; option: Option; options: Options }) => string | undefined>
>
type Setting = number | string | boolean
export type OptionValues = Record<string, Setting>

/** What the third argument of a program is, with its options written `as const`: `OptionsOf<typeof options>`. */
export type OptionsOf<Own extends Options> = {
  [Name in keyof Own]: Own[Name] extends { type: 'boolean' }
    ? boolean
    : Own[Name] extends { type: 'string' }
      ? Own[Name] extends { enum: readonly (infer Value)[] }
        ? Value
        : Own[Name] extends { anyOf: readonly [{ enum: readonly (infer Value)[] }, unknown] }
          ? Value | `#${string}`
          : string
      : number
}

/** The options of a program as a JSON Schema. */
export interface OptionsSchema {
  type: 'object'
  properties: Record<string, Option>
  additionalProperties: false
}
export const schemaOf = (options: Options): OptionsSchema => ({
  type: 'object',
  properties: structuredClone(options) as Record<string, Option>,
  additionalProperties: false,
})

export const MOST_OPTIONS = 12
/** Texts one can choose from. */
const MOST_CHOICES = 24
/** Letters of a name, a choice, and of what is said about an option. */
const LONGEST = { name: 40, choice: 60, about: 200 }

const LIKE = "{ type: 'integer', minimum: 1, maximum: 4, default: 2 }"
const LIKE_EITHER = "anyOf: [{ enum: ['mixed', 'white'] }, { format: 'color' }]"
const ABOUT = ['type', 'default', 'title', 'description', 'look']
const FIELDS: Record<string, string[]> = {
  number: ['minimum', 'maximum', 'multipleOf'],
  integer: ['minimum', 'maximum', 'multipleOf'],
  string: ['enum', 'format', 'anyOf'],
  boolean: [],
}
/** What others call these fields. */
const MEANT: Record<string, string> = {
  min: 'minimum',
  exclusiveMinimum: 'minimum',
  max: 'maximum',
  exclusiveMaximum: 'maximum',
  step: 'multipleOf',
  values: 'enum',
  choices: 'enum',
  options: 'enum',
  oneOf: 'anyOf',
  label: 'title',
  name: 'title',
}

/** Dividing leaves noise in the last digits, the more the larger the result is. */
export const isMultiple = (n: number, of: number) => {
  const times = Math.abs(n / of)
  return Math.abs(times - Math.round(times)) <= 1e-12 * Math.max(1, times)
}
const isColor = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)

/** The texts one can choose from, also where a color will do as well. */
export const textsOf = (option: Option & { type: 'string' }): readonly string[] =>
  'enum' in option ? option.enum : 'anyOf' in option ? option.anyOf[0].enum : []

/** What a value of an option must be. */
function mustOf(option: Option): Test {
  if (option.type === 'boolean') return boolean
  if (option.type === 'string') {
    const texts = textsOf(option)
    const color = !('enum' in option)
    const must = joined([...texts.map((one) => JSON.stringify(one)), ...(color ? ['a color as #rrggbb'] : [])])
    return (v) =>
      texts.includes(v as string) || (color && isColor(v))
        ? undefined
        : `${must}${texts.length ? '' : ', like #c8a27a'}`
  }
  const { minimum, maximum, multipleOf } = option
  const inside = option.type === 'integer' ? integer(minimum, maximum) : number(minimum, maximum)
  if (multipleOf === undefined) return inside
  return (v) =>
    !inside(v) && isMultiple(v as number, multipleOf) ? undefined : `${inside(NaN)} in steps of ${multipleOf}`
}

function wrongNumbers({ type, minimum, maximum, multipleOf }: Record<string, unknown>): string | undefined {
  const whole = type === 'integer'
  const is = (v: unknown): v is number => (whole ? Number.isSafeInteger(v) : Number.isFinite(v))
  const kind = whole ? 'a whole number' : 'a number'
  if (!is(minimum) || !is(maximum) || minimum >= maximum)
    return `needs a minimum and a larger maximum, each ${kind}: a slider goes from one to the other`
  if (multipleOf === undefined) return undefined
  if (!is(multipleOf) || multipleOf <= 0) return `multipleOf must be ${kind} above 0, got ${got(multipleOf)}`
  return isMultiple(minimum, multipleOf) && isMultiple(maximum, multipleOf)
    ? undefined
    : `minimum and maximum must be multiples of ${multipleOf} too, for every value is one`
}

function wrongTexts({ enum: choices, format, anyOf }: Record<string, unknown>): string | undefined {
  if (anyOf !== undefined) {
    const [first, second, ...more] = Array.isArray(anyOf) ? (anyOf as unknown[]) : []
    const only = (value: unknown, key: string) => isRecord(value) && Object.keys(value).join() === key
    if (choices !== undefined || format !== undefined || more.length || !only(first, 'enum') || !only(second, 'format'))
      return `for texts and colors it needs ${LIKE_EITHER}, in this order and with no enum or format beside it`
    return (
      wrongChoices((first as Record<string, unknown>).enum, 1) ??
      wrongFormat((second as Record<string, unknown>).format)
    )
  }
  if ((choices === undefined) === (format === undefined))
    return `needs either an enum, the texts one can choose from, or format: 'color', or for both ${LIKE_EITHER}`
  return format === undefined ? wrongChoices(choices, 2) : wrongFormat(format)
}

const wrongFormat = (format: unknown) =>
  format === 'color' ? undefined : `format can only be 'color', got ${got(format)}`

function wrongChoices(choices: unknown, least: number): string | undefined {
  const isText = (v: unknown) => typeof v === 'string' && v.trim() && v.length <= LONGEST.choice
  const fine =
    Array.isArray(choices) &&
    choices.length >= least &&
    choices.length <= MOST_CHOICES &&
    choices.every(isText) &&
    new Set(choices).size === choices.length
  return fine
    ? undefined
    : `enum must be ${least} to ${MOST_CHOICES} different texts of up to ${LONGEST.choice} letters`
}

const isName = (name: unknown) => typeof name === 'string' && /^[a-z]\w*$/i.test(name) && name.length <= LONGEST.name

/** The first thing that is wrong with an option as it is declared; `more` are the names of the host's own fields. */
function wrongOption(option: unknown, more: readonly string[]): string | undefined {
  if (!isRecord(option)) return `must be like ${LIKE}, got ${got(option)}`
  const { type } = option
  const own = typeof type === 'string' && Object.hasOwn(FIELDS, type) ? FIELDS[type]! : undefined
  if (!own) return `type must be "number", "integer", "string" or "boolean", got ${got(type)}`
  const known = [...ABOUT, ...own, ...more]
  const key = Object.keys(option).find((name) => !known.includes(name))
  if (key !== undefined) {
    const like = Object.hasOwn(MEANT, key) ? MEANT[key]! : key.length <= LONGEST.name ? closest(key, known, 1)[0] : ''
    const instead = like && known.includes(like) ? `did you mean "${like}"?` : `there are ${known.join(', ')}`
    return `no field of ${type === 'integer' ? 'an' : 'a'} ${type} is called ${got(key)}; ${instead}`
  }
  const wrong = type === 'string' ? wrongTexts(option) : type === 'boolean' ? undefined : wrongNumbers(option)
  if (wrong) return wrong
  const must = mustOf(option as unknown as Option)(option.default)
  if (must) return `default must be ${must}, got ${got(option.default)}: it is what counts where nobody says anything`
  const { look } = option
  if (look !== undefined && !isName(look))
    return `look must be a name in the values of a look, such as wood, got ${got(look)}`
  const about = ['title', 'description'].find((name) => {
    const text = option[name]
    return text !== undefined && (typeof text !== 'string' || !text.trim() || text.length > LONGEST.about)
  })
  return about && `${about} must be a text of up to ${LONGEST.about} letters`
}

/** What a program exports as `options`, or what is wrong with it: of one option by its name, or of all. */
export function optionsIn(
  value: unknown,
  fields: OptionFields = {},
): { options: Options; wrong: { message: string; name?: string }[] } {
  const none = (message: string) => ({ options: {}, wrong: [{ message }] })
  if (value === undefined) return { options: {}, wrong: [] }
  if (!isRecord(value)) return none(`options must be like { floors: ${LIKE} }, got ${got(value)}`)
  if (value.type === 'object' && isRecord(value.properties))
    return none(`options has only the options by their names, no type and properties around them: { floors: ${LIKE} }`)
  const names = Object.keys(value)
  if (names.length > MOST_OPTIONS)
    return none(`options has ${names.length}, but at most ${MOST_OPTIONS} are of use: keep those that change most`)
  const more = Object.keys(fields)
  const faults = new Map(
    names.map((name) => [
      name,
      isName(name)
        ? wrongOption(value[name], more)
        : `an option's name must be a word like floors or roofColor, of up to ${LONGEST.name} letters`,
    ]),
  )
  const options = Object.fromEntries(Object.entries(value).filter(([name]) => !faults.get(name))) as Options
  /** What the host says about its own fields of an option that is fine otherwise. */
  const wrongField = (name: string) => {
    const option = options[name] as Option & Record<string, unknown>
    for (const field of more) {
      const message = option[field] === undefined ? undefined : fields[field]!(option[field], { name, option, options })
      if (message) return message
    }
    return undefined
  }
  const wrong = names.flatMap((name) => {
    const message = faults.get(name) ?? wrongField(name)
    return message ? [{ message: `option ${got(name)}: ${message}`, name }] : []
  })
  return { options: wrong.length ? {} : (value as Options), wrong }
}

/** What is wrong with what is set for a program that has these, each to be said behind what the program is called. */
export function optionFaults(options: Options, set: object): { key: string; message: string }[] {
  const names = Object.keys(options)
  return Object.entries(set).flatMap(([key, value]) => {
    if (value === undefined) return []
    const fault = (message: string) => [{ key, message }]
    if (!Object.hasOwn(options, key)) {
      const [like] = key.length <= LONGEST.name ? closest(key, names, 1) : []
      const none = `has no option ${got(key)}`
      if (like) return fault(`${none}; did you mean "${like}"?`)
      return fault(`${none}: leave it out${names.length ? `. It has ${names.join(', ')}` : ', it has none at all'}`)
    }
    const option = options[key]!
    const must = mustOf(option)(value)
    if (!must) return []
    return fault(`takes ${must} for ${key}, got ${got(value)}; without it, it is ${got(option.default)}`)
  })
}

/** Of values that weren't meant for this program alone, those it has an option for that takes them. */
export const taken = (options: Options, values: OptionValues): OptionValues =>
  Object.fromEntries(Object.entries(values).filter(([key, value]) => !optionFaults(options, { [key]: value }).length))

/** The names in a look by which an option takes a value, the stronger one first. */
const namesOf = (name: string, { look }: Option) => (look === undefined ? [name] : [name, look])

/** What the values of a look, one of each list, are for a program: those that its options take. */
export function heard(options: Options, values: OptionValues): OptionValues {
  const found = Object.entries(options).flatMap(([name, option]) => {
    const must = mustOf(option)
    const key = namesOf(name, option).find((one) => Object.hasOwn(values, one) && !must(values[one]))
    return key === undefined ? [] : [[name, values[key]!] as const]
  })
  return Object.fromEntries(found)
}

/** The same before anybody has rolled: all that `heard` may give for an option, with the default where a roll may miss. */
export function mayHear(options: Options, values: Readonly<Record<string, Setting | Setting[]>>) {
  const found: Record<string, Setting | Setting[]> = {}
  for (const [name, option] of Object.entries(options)) {
    const must = mustOf(option)
    let all: Setting[] = [option.default]
    for (const key of namesOf(name, option).reverse()) {
      const given = Object.hasOwn(values, key) ? [values[key]!].flat() : []
      const fine = given.filter((one) => !must(one))
      if (!fine.length) continue
      all = [...new Set([...fine, ...(fine.length < given.length ? all : [])])]
      found[name] = all.length > 1 ? all : all[0]!
    }
  }
  return found
}

/** Every option of a program, as it is set or else its default. */
export const valuesOf = (options: Options, set: OptionValues = {}): OptionValues =>
  Object.fromEntries(
    // What every object has, such as "constructor", is not set.
    Object.entries(options).map(([name, option]) => [
      name,
      (Object.hasOwn(set, name) ? set[name] : undefined) ?? option.default,
    ]),
  )
