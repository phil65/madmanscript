/**
 * A file that makes data: `export default function name(input, dice, settings)`, and perhaps constants it exports beside that. What
 * it makes is only up to the input, the settings and the seed, in every engine: no clock, no chance but the dice, and each call begins
 * anew. It knows nothing of what the data are.
 */
import {
  type Code,
  CodeError,
  codeOf,
  fail,
  type Functions,
  globalsOf,
  lineOf,
  reader,
  type RunOptions,
  wordsOf,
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
}
/** Code that stands before the file, and the functions it calls: there while the function of the file runs, and only then. */
export interface Extra {
  before: string
  functions: readonly string[]
}
export interface Extended extends Generator {
  make(
    input: unknown,
    roll: (name: string) => number,
    options?: MakeSettings & { functions?: Functions; at?: (line: (stack: unknown) => number | undefined) => void },
  ): Promise<unknown>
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
const REFUSED = {
  Date: CLOCK,
  crypto: CLOCK,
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
const STEADY = oneLine(`const __refuse = (what) => function () { throw new Error(what) };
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
    String.prototype.localeCompare = function (other) {
      const [a, b] = [String(this), String(other)];
      return a < b ? -1 : a > b ? 1 : 0;
    };
  })();
  const crypto = { randomUUID: __refuse(__clock), getRandomValues: __refuse(__clock) };`)

/** Every number has a name, so one more decision changes none of the others. */
const DICE = oneLine(`const __dice = {
    between: (name, from, to) => from + (to - from) * __roll(name),
    whole: (name, from, to) => from + Math.floor(__roll(name) * (to - from + 1)),
    pick: (name, list) => list[Math.floor(__roll(name) * list.length)],
    chance: (name, share) => __roll(name) < share,
  };`)
const BEFORE = `${STEADY} ${DICE}`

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
const DICE_AT = `const __diceAt = (at) => { const __roll = (name) => __rollAt(at, name); ${DICE} return __dice };`
/** Those a file begins with: they mean nothing, but can't stand in a function. */
const TYPES_FIRST = /^(?:\s*import type [^'"`;]*['"][^'"\n]*['"];?)+/
/** How many results of the largest size one run for many may give back. */
const TOGETHER = 20

/** Each notes where it was called: an error has its line by itself, but what is told later doesn't. */
const helping = (names: readonly string[]) =>
  names
    .map((name) => ` const ${name} = (...given) => __help("${name}", given[0], given[1], new Error("").stack);`)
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
  /** Milliseconds for one call; the same time again is there for reading the file, which nothing can stop in between. */
  timeout: number
  /** Bytes of what one call gives back. */
  most: number
  /** What the file may call, also outside of its function. The same for the same each time: that is up to the host. */
  functions?: Functions
  /** Names of functions that are there for one `make` only, which says what they do (`help`), with the line of each call. */
  helpers?: readonly string[]
  /** Names that mean something elsewhere, and why not here. */
  refuse?: Readonly<Record<string, string>>
}

/** Reads such a file; throws a `CodeError` when that can't be done. */
export const generatorOf = (source: string, options: GeneratorOptions): Generator =>
  extended(source, options, { before: '', functions: [] })

export function extended(
  source: string,
  { helpers = [], refuse = {}, functions, ...options }: GeneratorOptions,
  extra: Extra,
): Extended {
  if (source.length > LONGEST) throw new CodeError(`it is longer than ${LONGEST / 1000},000 letters`, undefined, 'read')
  const { text, constants, main } = withoutExports(source, options.timeout)
  const after = `if (__asked !== null) { const __all = { ${constants.join(', ')} }; return Object.fromEntries(__asked.map((name) => [name, __all[name]])) } if (typeof ${main} !== 'function') throw new Error('what "export default" stands before is no function'); return ${main}(__input, __dice, __settings, __more)`
  const code = codeOf(text, {
    ...options,
    foreign: true,
    typescript: true,
    before: BEFORE + helping(helpers) + extra.before,
    after,
  })
  if (!main) throw new CodeError(NO_FUNCTION, undefined, 'read')
  const nameOf = (name: unknown) => {
    if (typeof name === 'string' || typeof name === 'number') return String(name)
    throw fail('the first thing dice take is a name of its own for each decision: dice.between("width", 6, 9)')
  }
  let many: Code | undefined | null
  const forMany = (): Code | null => {
    const own = globalsOf(text).filter((name) => !HARMLESS.includes(name))
    const words = wordsOf(text)
    if (helpers.length || !own.every((name) => Object.hasOwn(functions ?? {}, name))) return null
    if (NOTICING.some((word) => words.has(word))) return null
    try {
      const inside = text.replace(TYPES_FIRST, (types) => types.replace(/\S/g, ' '))
      return codeOf(inside, {
        ...options,
        most: options.most * TOGETHER,
        foreign: true,
        typescript: true,
        before: `${STEADY} ${frozen([...HARMLESS, ...own])} ${DICE_AT} const __file = async (__input, __dice, __settings) => { `,
        after: `return ${main}(__input, __dice, __settings) }; const __made = []; for (let i = 0; i < __items.length; i++) __made.push(await __file(__items[i].input, __diceAt(i), __items[i].settings)); return __made`,
      })
    } catch {
      // What only a whole file can have, such as an import further down.
      return null
    }
  }
  const tooMuch = (what: string) => new CodeError(`${what} more than ${options.most / 1000} kB`, undefined, 'run')
  // What is refused stays refused, whatever the host calls its functions.
  const always = { ...functions, ...refusing({ ...REFUSED, ...refuse }) }
  const early = (helper: unknown) => {
    throw fail(`${String(helper)}() is called outside of "export default function": only what that gives back counts`)
  }
  const notYet = Object.fromEntries(
    extra.functions.map((name) => [
      name,
      () => {
        throw fail('ask, show and tools are only there inside of "export default function"')
      },
    ]),
  )
  return {
    constants: async (names, more) => {
      // The file runs also when it has none of them: it may fail before anything is asked.
      const known = names.filter((name) => constants.includes(name))
      const { value, cut } = await code(
        {
          functions: { ...always, ...notYet, __roll: () => 0, __help: early },
          data: { __asked: known, __input: null, __settings: undefined, __more: undefined },
        },
        more,
      )
      if (cut) throw tooMuch(`${known.join(' and ')} is`)
      return value as Record<string, unknown>
    },
    lineOf: (name, field) => lineOf(text, name, field),
    globals: () => globalsOf(text),
    make: async (input, roll, { settings, more, help, functions: own, at, ...limits } = {}) => {
      at?.((stack) => code.lineIn(String(stack)))
      const helped = (helper: unknown, name: unknown, fields: unknown, stack: unknown) =>
        help?.(String(helper), name, fields, code.lineIn(String(stack)))
      const { value, cut } = await code(
        {
          functions: { ...always, ...own, __roll: (name: unknown) => roll(nameOf(name)), __help: helped },
          data: { __asked: null, __input: input, __settings: settings, __more: more },
        },
        limits,
      )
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
            functions: { ...always, __rollAt: rollAt },
            data: { __items: items.map(({ input }) => ({ input, settings: { ...settings } })) },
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
