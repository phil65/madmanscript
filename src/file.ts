/**
 * One file that says everything about itself: `export const meta` (what it is), `export const options` (what can be set),
 * `export const input` and `export const gives` (what goes in and what comes out) and one `export default function (input, dice, set)`. This is the short way to use one; `generatorOf` and `optionsIn`
 * are the same in single steps, for a host that wants to say its own words about what is wrong.
 */
import { CodeError, type Functions, type RunOptions } from './code.js'
import { chance } from './dice.js'
import { type GeneratorOptions, generatorOf, type Help } from './generator.js'
import { checked, type Kinds, type PortFault, type Ports, wrongPorts } from './ports.js'
import { type Run, type StartOptions, startRun } from './run.js'
import {
  optionFaults,
  type OptionFields,
  optionsIn,
  type Options,
  type OptionsSchema,
  type OptionValues,
  schemaOf,
  valuesOf,
} from './options.js'

/** Something about an option: the line is there when it is the file's fault, not that of who set it. */
export interface OptionFault {
  option?: string
  message: string
  line?: number
}

/** The options of a file are declared wrong, or something was set that they don't take. The message has all of them. */
export class OptionsError extends CodeError {
  constructor(readonly faults: readonly OptionFault[]) {
    super(faults.map(({ message }) => message).join('\n'), faults[0]?.line, 'read')
  }
}

/** Of what is wrong with one input or result. */
const MOST_FAULTS = 5

export interface FileOptions extends GeneratorOptions {
  /** Further constants that this kind of file may export, such as `clip`: they are in `constants`. With `input` or `gives` among them these are the host's to check. */
  exports?: readonly string[]
  /** What `{ kind: 'house' }` means in `input` and `gives`: says what is wrong with such a value. */
  kinds?: Kinds
  /** Further fields that an option may have in this kind of file, such as `axis`: each says what is wrong with its value. */
  optionFields?: OptionFields
}

export interface MakeOptions extends RunOptions {
  /** What is set; the rest is as the file has it. */
  set?: OptionValues
  /** The dice go by it: the same seed makes the same. Without one it is 0. */
  seed?: string | number
  /** Instead of a seed: a number from 0 to 1 (not included) for each name. */
  roll?: (name: string) => number
  /** The fourth thing the function gets. */
  more?: unknown
  /** What the `helpers` do. */
  help?: Help
  /** What the names in `during` mean for this call. */
  functions?: Functions
  /** Gets the lines the program wrote with `console`, once it is done, if there are any. Of one that fails the error has them. */
  log?: (lines: readonly string[]) => void
}

export interface RunSettings extends StartOptions, Pick<MakeOptions, 'set' | 'seed' | 'roll' | 'log'> {
  /** Milliseconds of computing. Waiting for an answer or a tool doesn't count. */
  timeout?: number
}

export interface OpenFile {
  /** As the file has it: what has to be in it is up to the kind of file, so whoever knows that checks it. */
  readonly meta: unknown
  readonly options: Options
  /** The options as a JSON Schema: for a form, for a tool. */
  readonly schema: OptionsSchema
  /** What its function takes and gives back, if the file says so: then `make` and `start` hold both to it. */
  readonly input?: Ports
  readonly gives?: Ports
  /** The names it uses that it doesn't declare, `Math` as well as functions of the host. */
  readonly globals: readonly string[]
  /** The `exports` it has. */
  readonly constants: Readonly<Record<string, unknown>>
  /** The line of a constant, or of a field in it. */
  lineOf(name: string, field?: string): number | undefined
  /** Calls its function: plain data in, plain data out. Throws an `OptionsError` before that when `set` doesn't fit. */
  make(input: unknown, options?: MakeOptions): Promise<unknown>
  /**
   * `make` for many, each with its seed, in one go: for small programs, where starting takes longer than running. Nothing
   * comes back when that can't be done or one fails: `make` them one by one then, which says what is wrong.
   */
  together(
    items: readonly { input: unknown; seed?: string | number }[],
    options?: Pick<MakeOptions, 'set' | 'signal'>,
  ): Promise<unknown[] | undefined>
  /**
   * The same for a file that talks: `ask`, `show` and `tools` are there in its function, and what it does with them comes
   * as events. Throws an `OptionsError` when `set` doesn't fit, a `CodeError` when the file has a name of these for itself.
   */
  start(input: unknown, options?: RunSettings): Run
}

/**
 * Reads a file and what it says about itself, for which it runs once, without its function. Throws a `CodeError` with the
 * line when that can't be done.
 */
export async function openFile(text: string, options: FileOptions, limits: RunOptions = {}): Promise<OpenFile> {
  const { exports = [], kinds = {}, optionFields, ...rest } = options
  const generator = generatorOf(text, rest)
  const all = await generator.constants(['meta', 'options', 'input', 'gives', ...exports], limits)
  const { meta, options: declared, ...others } = all
  // A host that asks for one of these names itself means something of its own by it.
  const ours = ['input', 'gives'].filter((name) => !exports.includes(name))
  const constants = Object.fromEntries(Object.entries(others).filter(([name]) => !ours.includes(name)))
  const { options: own, wrong } = optionsIn(declared, optionFields)
  if (wrong.length)
    throw new OptionsError(
      wrong.map(({ message, name }) => ({ option: name, message, line: generator.lineOf('options', name) })),
    )
  const portsOf = (name: string) => {
    const ports = ours.includes(name) ? others[name] : undefined
    const bad = ports === undefined ? undefined : wrongPorts(ports, kinds)
    if (bad) throw new CodeError(`${name} ${bad.message}`, generator.lineOf(name, bad.name), 'read')
    return ports as Ports | undefined
  }
  const [inputs, outputs] = [portsOf('input'), portsOf('gives')]
  const held = (name: string, faults: readonly PortFault[], says: string) => {
    if (!faults.length) return
    const messages = faults.slice(0, MOST_FAULTS).map(({ message }) => `${says}: ${message}`)
    if (faults.length > MOST_FAULTS) messages.push(`and ${faults.length - MOST_FAULTS} more like these`)
    throw new CodeError(messages.join('\n'), generator.lineOf(name, faults[0]!.port), 'run')
  }
  const inputOf = (input: unknown) => {
    if (!inputs) return input
    const { value, faults } = checked(inputs, input ?? {}, { kinds })
    held('input', faults, 'its input')
    return value
  }
  const resultOf = (result: unknown) => {
    if (!outputs) return result
    const { value, faults } = checked(outputs, result, { kinds, strict: true })
    held('gives', faults, 'what it gives back')
    // Again, for the defaults are in it now.
    if (new TextEncoder().encode(JSON.stringify(value)).length > options.most)
      throw new CodeError(`it gives back more than ${options.most / 1000} kB`, undefined, 'run')
    return value
  }
  const settingsOf = (set: OptionValues) => {
    const faults = optionFaults(own, set)
    if (faults.length)
      throw new OptionsError(faults.map(({ key, message }) => ({ option: key, message: `it ${message}` })))
    return valuesOf(own, set)
  }
  const rollOf = (seed: string | number) => (name: string) => chance(seed, name)
  return {
    meta,
    options: own,
    schema: schemaOf(own),
    ...(inputs && { input: structuredClone(inputs) }),
    ...(outputs && { gives: structuredClone(outputs) }),
    get globals() {
      return generator.globals()
    },
    constants,
    lineOf: (name, field) => generator.lineOf(name, field),
    make: async (input, { set = {}, seed = 0, roll = rollOf(seed), ...more } = {}) =>
      resultOf(await generator.make(inputOf(input), roll, { ...more, settings: settingsOf(set) })),
    together: async (items, { set = {}, signal } = {}) => {
      const settings = settingsOf(set)
      try {
        const each = items.map(({ input, seed = 0 }) => ({ input: inputOf(input), roll: rollOf(seed) }))
        return (await generator.together(each, { settings, ...(signal && { signal }) }))?.map(resultOf)
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof CodeError) return undefined
        throw error
      }
    },
    start: (input, { set = {}, seed = 0, roll = rollOf(seed), timeout, log, ...more } = {}) => {
      const run = startRun(text, rest, { input: inputOf(input), roll, settings: settingsOf(set), timeout, log }, more)
      if (!outputs) return run
      const result = run.result.then(resultOf)
      // As in the run itself: who only listens to events hears of it there.
      result.catch(() => undefined)
      return { ...run, result }
    },
  }
}
