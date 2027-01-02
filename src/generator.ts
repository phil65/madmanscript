/**
 * A file that makes data: `export default function name(input, dice, settings)`, and perhaps constants it exports beside that. What
 * it makes is up to the input, the settings and the seed in every engine, unless the host allows a clock.
 * Each call begins anew. It knows nothing of what the data are.
 */
import {
  type Clock,
  type CodeOptions,
  type Given,
  CodeError,
  compiled,
  fail,
  type Functions,
  NameTaken,
  randomName,
  reader,
  type RunOptions,
} from './code.js'

export interface Generator {
  /** What it exports by these names, those it has, from one run. */
  constants(names: readonly string[], options?: RunOptions): Promise<Record<string, unknown>>
  /** The line of such a constant, or of a field in it. */
  lineOf(name: string, field?: string): number | undefined
  /** The names it uses and doesn't declare. */
  globals(): readonly string[]
  /**
   * What its function gives back for an input: plain data in, plain data out. `roll` is a number from 0 to 1 for a name;
   * `settings`, if there are any, are the third thing the function gets, `more` the fourth. `help` is called for the `helpers` of the file.
   */
  make(input: unknown, roll: (name: string) => number, options?: MakeSettings): Promise<unknown>
  /**
   * The same for many inputs in one go, which saves all but one start: that costs far more than a small program. It is only a try,
   * with the time of one run for all: nothing comes back when one fails, or when it isn't sure that none leaves a trace for the next.
   */
  together(items: readonly Item[], options?: Pick<MakeSettings, 'settings' | 'signal'>): Promise<unknown[] | undefined>
}
export interface Item {
  input: unknown
  roll: (name: string) => number
}
interface MakeSettings extends RunOptions {
  settings?: Readonly<Record<string, unknown>>
  more?: unknown
  help?: Help
  /** What the names in `during` mean for this call. */
  functions?: Functions
  /** Gets the lines the program wrote with `console`, once it is done, if there are any. Of one that fails the error has them. */
  log?: (lines: readonly string[]) => void
}

/**
 * What a helper gives the file for a name and fields: `part("seat", { … })`. What it throws with `fail` has the line of
 * that call, and `line` is for what only shows later.
 */
export type Help = (helper: string, name: unknown, fields: unknown, line: number | undefined) => unknown

/** Why a file can't be used that has no function to call. */
export const NO_FUNCTION = 'there is no "export default function": that is what is called'

const CLOCK = 'there is no clock here: the same input always gives the same'

/** In the place of what gives something else each time, or is there in some engines only; also for import and require. */
const WITHOUT_CLOCK = {
  Date: CLOCK,
  AbortSignal: CLOCK,
  AbortController: CLOCK,
  crypto: CLOCK,
}
const REFUSED = {
  Buffer: 'there is no Buffer here',
  require: 'nothing can be loaded here: all it needs is in this file',
}
const refusing = (names: Readonly<Record<string, string>>): Functions =>
  Object.fromEntries(
    Object.entries(names).map(([name, why]) => [
      name,
      () => {
        throw fail(why)
      },
    ]),
  )

const oneLine = (code: string) => code.replace(/\n\s*/g, ' ')

/**
 * Put before all, so that it gives the same each time, with `REFUSED` among its globals. `Math.sin` and its like differ
 * between engines in the last digits: they are cut off. Texts are compared letter by letter, whatever language the host
 * speaks.
 */
const steady = (letters: string) =>
  oneLine(`const __refuse = (what) => function () { throw new Error(what) };
  const __clock = "${CLOCK}";
  class Date { constructor() { throw new Error(__clock) } static now() { throw new Error(__clock) } }
  (() => {
    const { round, abs } = Math;
    const cut = (n) => (abs(n) < 1000 ? round(n * 1e12) / 1e12 : Number(n.toPrecision(14)));
    for (const name of ["sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sinh", "cosh", "tanh", "asinh", "acosh", "atanh", "exp", "expm1", "log", "log2", "log10", "log1p", "pow", "cbrt", "hypot"]) {
      const own = Math[name];
      Math[name] = (...given) => cut(own(...given));
    }
    Math.random = __refuse("Math.random is another number each time: take dice.between(name, from, to)");
    ${letters}
  })();
  const crypto = { randomUUID: __refuse(__clock), getRandomValues: __refuse(__clock) };`)

const STEADY = steady(`String.prototype.localeCompare = function (other) {
    const [a, b] = [String(this), String(other)];
    return a < b ? -1 : a > b ? 1 : 0;
  };`)
/** Leave the built-ins alone so the interpreter can use them again on the next start. */
const copied = (math: string) =>
  `import ${math} from "Math"; const Math = Object.defineProperties({}, Object.getOwnPropertyDescriptors(${math})); ${steady('')}`
// Imports can reach the original Math. Its tag, the guard and the length of the first line can also be noticed.
const NEEDS_ORDINARY =
  /\bimport\b(?!\s+type\b)|\b(?:RegExp|localeCompare)\b|\.\s*stack\b|\bMath\b(?!\s*\.)|\bMath\s*\.\s*toString\b/

/** The file can read a function as text. Keep the name we call it with outside of it. */
const DICE = oneLine(`(roll => ({
    between: (name, from, to) => from + (to - from) * roll(name),
    whole: (name, from, to) => from + Math.floor(roll(name) * (to - from + 1)),
    pick: (name, list) => list[Math.floor(roll(name) * list.length)],
    chance: (name, share = 0.5) => roll(name) < share,
  }))`)

/**
 * For many calls in one run. The file stands in a function, so that all it declares is new for each call; what is left are the
 * built-in things and the functions of the host. Those are frozen, all that can be reached with these names or without any:
 * whoever changes one fails then.
 */
const HARMLESS =
  'undefined NaN Infinity Object Array String Number Boolean BigInt Math JSON Map Set Symbol Error TypeError RangeError SyntaxError ReferenceError EvalError URIError AggregateError parseInt parseFloat isNaN isFinite structuredClone console'.split(
    ' ',
  )
/** A file with one of these could notice that, or go on when it is the turn of the next: it always runs singly. */
const NOTICING =
  'TryStatement isFrozen isSealed isExtensible getOwnPropertyDescriptor getOwnPropertyDescriptors stack async await AwaitExpression then fromAsync'.split(
    ' ',
  )
/** A set and not a list: into one of those the interpreter puts no prototype whose getters throw. */
const frozen = (names: readonly string[]) =>
  oneLine(`(() => {
    const { getOwnPropertyDescriptor, getOwnPropertyNames, getOwnPropertySymbols, getPrototypeOf, freeze } = Object;
    const all = new Set([
      ...[[], new Map(), new Set(), ""].map((one) => one[Symbol.iterator]()), [].values().map((one) => one), "".matchAll(/a/g),
      (function* () {})(), function* () {}, getPrototypeOf(/a/), ${names.join(', ')}]);
    for (const one of all) {
      if (one === null || (typeof one !== "object" && typeof one !== "function")) continue;
      all.add(getPrototypeOf(one));
      for (const key of [...getOwnPropertyNames(one), ...getOwnPropertySymbols(one)]) {
        const { value, get, set } = getOwnPropertyDescriptor(one, key);
        all.add(value).add(get).add(set);
      }
      freeze(one);
    }
  })();`)
/** Those a file begins with: they mean nothing, but can't stand in a function. */
const TYPES_FIRST = /^(?:\s*import type [^'"`;]*['"][^'"\n]*['"];?)+/
/** How many results of the largest size one run for many may give back. */
const TOGETHER = 20

/** Each notes where it was called: an error has its line by itself, but what is told later doesn't. */
const helping = (names: readonly string[], host: string) =>
  names
    .map(
      (name) =>
        ` const ${name} = (help => (...given) => help("${name}", given[0], given[1], new Error("").stack))(${host}.helped);`,
    )
    .join('')

/** Letters of a text; the largest style anybody has written had 80,000. */
const LONGEST = 150_000
/** Each of them means reading the text once more. */
const EXPORTS = 20
/** As long as the word "default", in whose place it is written: nothing moves. */
const NAMELESS = 'var $_='
const NAME = String.raw`[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*`
const FUNCTION = new RegExp(String.raw`^\s*(?:async\s+)?function\s+(${NAME})`, 'u')
const DECLARED = new RegExp(String.raw`^\s+(?:const|let|var|(?:async\s+)?function\s*\*?|class)\s+(${NAME})`, 'u')

interface Exports {
  /** Each letter where it was, so that every line keeps its number. */
  text: string
  constants: string[]
  /** The name by which its function can be called. */
  main?: string
}

/**
 * The text without the word "export": the sandbox runs no modules, and its parser says where one stands. Each time only
 * what comes after the last one is read again. What else is wrong with it is left to whoever reads all of it.
 */
function withoutExports(source: string, timeout: number): Exports {
  const end = performance.now() + timeout
  const read = reader(true)
  const constants: string[] = []
  let main: string | undefined
  let [done, rest] = ['', source]
  while (true) {
    const { at } = read(rest) ?? {}
    const start = at ? offsetOf(rest, at) : rest.length
    const found = /^export(\s+default\b)?/.exec(rest.slice(start, start + 200))
    if (!found) return { text: done + rest, constants, ...(main && { main }) }
    if (constants.length > EXPORTS) throw new CodeError(`it exports more than ${EXPORTS} things`, undefined, 'read')
    if (performance.now() > end) throw new CodeError('it takes too long to read', undefined, 'endless')
    const after = rest.slice(start + found[0].length)
    const blank = found[0].replace('export', '      ')
    done += rest.slice(0, start)
    if (found[1]) {
      const name = FUNCTION.exec(after)?.[1]
      // A function with a name is there for all of the file; anything else gets one.
      main = name ?? '$_'
      rest = blank.replace('default', name ? '       ' : NAMELESS) + after
      continue
    }
    const name = DECLARED.exec(after)?.[1]
    if (!name) {
      const line = done.split('\n').length
      throw new CodeError('write "export" before what it is about: export const …', line, 'read')
    }
    constants.push(name)
    rest = blank + after
  }
}

function offsetOf(text: string, { line, column }: { line: number; column: number }): number {
  let start = 0
  for (let i = 1; i < line; i++) start = text.indexOf('\n', start) + 1
  return start + column - 1
}

export interface GeneratorOptions {
  /** Allow the clock and chance. A run can then go on only from its saved state. */
  clock?: true
  /** Milliseconds for one call; the same time again is there for reading the file, which nothing can stop in between. */
  timeout: number
  /** Bytes of what one call gives back. */
  most: number
  /** A text the host vouches for: it needs no guard for regular expressions. */
  trusted?: boolean
  /** What the file may call, also outside of its function. The same for the same each time: that is up to the host. */
  functions?: Functions
  /** Names of functions that are there for one `make` only, which says what they do (`help`), with the line of each call. */
  helpers?: readonly string[]
  /** Helpers that give way to a name the file has for itself. */
  yielding?: readonly string[]
  /** Names for one `make` only. It gives their meanings as `functions`. */
  during?: readonly string[]
  /** Names that mean something elsewhere, and why not here. */
  refuse?: Readonly<Record<string, string>>
}

/** Reads such a file; throws a `CodeError` when that can't be done. */
export const generatorOf = (source: string, options: GeneratorOptions): Generator => extended(source, options)

export interface Talk {
  name: string
  before: string
  clock?: Clock
}

const forbidden = ({ clock }: { clock?: true }) => (clock ? REFUSED : { ...WITHOUT_CLOCK, ...REFUSED })

/** The same rules for a talking program without exports, a main function or dice. */
export function bare(
  text: string,
  options: CodeOptions,
  { functions, data, log }: Given & Pick<MakeSettings, 'log'>,
  talk: Talk,
) {
  const before = (options.clock ? '' : STEADY) + talk.before + (options.before ?? '')
  const code = compiled(text, { ...options, before, foreign: true }, talk.clock)
  const always = { ...functions, ...refusing(forbidden(options)) }
  return {
    lineIn: (stack: unknown) => code.lineIn(String(stack)),
    async run(own: Functions, limits: RunOptions) {
      const { value, cut, logs } = await code({ functions: { ...always, ...own }, data }, limits)
      if (logs.length) log?.(logs)
      if (cut) throw new CodeError(`it gives back more than ${options.most / 1000} kB`, undefined, 'run')
      return value
    },
  }
}

export function extended(
  source: string,
  {
    trusted,
    helpers = [],
    yielding = [],
    refuse = {},
    functions = {},
    during: names = [],
    ...options
  }: GeneratorOptions,
  extra?: Talk,
): Generator & { lineIn(stack: unknown): number | undefined } {
  if (source.length > LONGEST) throw new CodeError(`it is longer than ${LONGEST / 1000},000 letters`, undefined, 'read')
  const { text, constants, main } = withoutExports(source, options.timeout)
  // Neither the file nor a function of the host can know these names when it is written.
  const secret = extra?.clock?.data.secret ?? randomName()
  const host = `host_${secret}`
  const data = `data_${secret}`
  const dice = `dice_${secret}`
  const during = extra ? [...names, extra.name] : [...names]
  const begin = during.length ? `${host}.begin();` : ''
  const after = oneLine(`
    if (${data}.asked !== null) return ((all) => Object.fromEntries(${data}.asked.map((name) => [name, all[name]])))({ ${constants.join(', ')} });
    if (typeof ${main} !== 'function') throw new Error('what "export default" stands before is no function');
    ${begin} return ${main}(${data}.input, ${dice}, ${data}.settings, ${data}.more)`)
  // A host name could hide a built-in needed for the copy.
  const fast =
    !options.clock &&
    trusted === true &&
    !during.length &&
    !Object.keys(functions).length &&
    ![...helpers, ...Object.keys(refuse)].some((name) => ['Math', 'Object', 'String'].includes(name)) &&
    !NEEDS_ORDINARY.test(text)
  const codeWith = (names: readonly string[], copy: boolean): ReturnType<typeof compiled> => {
    const first = options.clock ? '' : copy ? copied(`math_${secret}`) : STEADY
    const before = `${first} const ${dice} = ${DICE}(${host}.rolls);${helping(names, host)}${extra?.before ?? ''}`
    try {
      const code = compiled(text, { ...options, foreign: !copy, typescript: true, before, after }, extra?.clock)
      // Whole words of the code: neither "facadeObject" nor a comment is one. Looking through all of it is the slow part.
      const isOwn = (name: string) =>
        new RegExp(`\\b${name}\\b`).test(text) && !code.globals().includes(name) && code.words().has(name)
      if (copy && ['Object', 'String'].some(isOwn)) return codeWith(names, false)
      return code
    } catch (error) {
      if (!(error instanceof NameTaken)) throw error
      if (copy && error.twice === 'Math') return codeWith(names, false)
      if (!yielding.includes(error.twice) || !names.includes(error.twice)) throw error
      return codeWith(
        names.filter((name) => name !== error.twice),
        copy,
      )
    }
  }
  const code = codeWith(helpers, fast)
  if (!main) throw new CodeError(NO_FUNCTION, undefined, 'read')
  const nameOf = (name: unknown) => {
    if (typeof name === 'string' || typeof name === 'number') return String(name)
    throw fail('the first thing dice take is a name of its own for each decision: dice.between("width", 6, 9)')
  }
  let many: ReturnType<typeof compiled> | undefined | null
  const forMany = (): ReturnType<typeof compiled> | null => {
    if (options.clock) return null
    const own = code.globals().filter((name) => !HARMLESS.includes(name))
    if (helpers.length || during.length || !own.every((name) => Object.hasOwn(functions, name))) return null
    const words = code.words()
    if (NOTICING.some((word) => words.has(word))) return null
    try {
      const inside = text.replace(TYPES_FIRST, (types) => types.replace(/\S/g, ' '))
      // The loop is outside the file's scope. Even its stack has no name of ours in it.
      const each = oneLine(`return (async (file) => {
        const made = [];
        for (let i = 0; i < ${data}.length; i++) made.push(await file(${data}[i], ${DICE}(name => ${host}.rollAt(i, name))));
        return made
      })(async (item_${secret}, ${dice}) => { `)
      return compiled(inside, {
        ...options,
        most: options.most * TOGETHER,
        foreign: true,
        typescript: true,
        before: `${STEADY} ${frozen([...HARMLESS, ...own])} ${each}`,
        after: `return ${main}(item_${secret}.input, ${dice}, item_${secret}.settings) })`,
      })
    } catch {
      // What only a whole file can have, such as an import further down.
      return null
    }
  }
  const tooMuch = (what: string) => new CodeError(`${what} more than ${options.most / 1000} kB`, undefined, 'run')
  // What is refused stays refused, whatever the host calls its functions.
  const refused = refusing({ ...forbidden(options), ...refuse })
  const early = (helper: unknown) => {
    throw fail(`${String(helper)}() is called outside of "export default function": only what that gives back counts`)
  }
  const tooEarly = (name: string) =>
    name === extra?.name
      ? 'ask, show and tools are only there inside of "export default function"'
      : `${name} is there only while "export default function" runs`
  const notYet = refusing(Object.fromEntries(during.map((name) => [name, tooEarly(name)])))
  const always = { ...functions, ...notYet, ...refused }
  const lineIn = (stack: unknown) => code.lineIn(String(stack))
  return {
    constants: async (names, more) => {
      // The file runs also when it has none of them: it may fail before anything is asked.
      const known = names.filter((name) => constants.includes(name))
      const { value, cut } = await code(
        {
          functions: { ...always, [host]: { rolls: () => 0, helped: early } },
          data: { [data]: { asked: known } },
        },
        more,
      )
      if (cut) throw tooMuch(`${known.join(' and ')} is`)
      return value as Record<string, unknown>
    },
    lineIn,
    lineOf: code.lineOf,
    globals: code.globals,
    make: async (input, roll, { settings, more, help, functions: own = {}, log, ...limits } = {}) => {
      let running = extra?.clock?.data.running ?? false
      const begin = () => {
        running = true
        if (extra?.clock) extra.clock.data.running = true
      }
      const check = (name: string) => {
        if (!running && during.includes(name)) throw fail(tooEarly(name))
      }
      const given = Object.fromEntries(
        Object.entries(own).filter(([name]) => during.includes(name) && !Object.hasOwn(refused, name)),
      )
      const helped = (helper: unknown, name: unknown, fields: unknown, stack: unknown) =>
        help?.(String(helper), name, fields, lineIn(stack))
      const { value, cut, logs } = await code(
        {
          functions: {
            ...always,
            ...given,
            [host]: { begin, rolls: (name: unknown) => roll(nameOf(name)), helped },
          },
          data: { [data]: { asked: null, input, settings, more } },
        },
        limits,
        during.length ? check : undefined,
      )
      if (logs.length) log?.(logs)
      if (cut) throw tooMuch('it gives back')
      return value
    },
    together: async (items, { settings, signal } = {}) => {
      many ??= many === null ? null : forMany()
      if (!many) return undefined
      const rollAt = (at: number, name: unknown) => items[at]!.roll(nameOf(name))
      try {
        const { value, cut } = await many(
          {
            functions: { ...always, [host]: { rollAt } },
            data: { [data]: items.map(({ input }) => ({ input, settings: { ...settings } })) },
          },
          { ...(signal && { signal }) },
        )
        const small = (one: unknown) => new TextEncoder().encode(JSON.stringify(one) ?? '').length <= options.most
        return !cut && (value as unknown[]).every(small) ? (value as unknown[]) : undefined
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof CodeError) return undefined
        throw error
      }
    },
  }
}
