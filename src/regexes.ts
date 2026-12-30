/**
 * Regular expressions in a program. One runs on the engine of the host, where nothing can end it: /^(a+)+$/
 * takes a second on 27 letters and doubles with each more. So before each of them it is counted how long it can take at
 * most, and what may take too long is refused.
 */

/** Ways through a text times the length of the expression: about a second. */
const MOST = 1e8
/** Characters of an expression; nobody writes a longer one by hand. */
const LONGEST = 1000
const REPEATED = /^(?:[*+]|\{\d+(?:,\d*)?\})\??/

/**
 * How much work an expression can be on a text of this length, at most: in how many ways its beginning and the ends of its
 * repetitions can lie one after the other in the text, twice as many for each "|" and "?", and all of it each time.
 * Repeated groups split again and again: Infinity.
 */
export function mostSteps(source: string, flags: string, length: number): number {
  // Sets in sets and texts in them; and what a group has found, which costs far more than a letter, even when it is empty.
  if (flags.includes('v') || source.length > LONGEST || /\\(?:[1-9]|k)/.test(source.replaceAll('\\\\', '')))
    return Infinity
  const each = length + 1
  let steps = each
  // What looks ahead or back begins at the same place again: its ends aren't one after the other.
  const ordered = !/\(\?<?[=!]/.test(source)
  let ends = 1
  let size = source.length + 1
  let group = false
  for (let i = 0; i < source.length;) {
    const rest = source.slice(i)
    const repeated = REPEATED.exec(rest)?.[0]
    if (repeated) {
      if (group) return Infinity
      // What has to be there four times makes the expression longer; "{4}" leaves no choice then.
      size += Number(/^\{(\d+)/.exec(repeated)?.[1] ?? 0)
      if (!/^\{\d+\}/.test(repeated)) steps *= ordered ? (each + ends) / ++ends : each
      i += repeated.length
      continue
    }
    // Not the one of "(?:", "(?=", "(?<name>".
    if (rest[0] === '?' || rest[0] === '|') steps *= 2
    group = rest[0] === ')'
    if (rest[0] === '(') i += /^\((?:\?(?:[:=!]|<[=!]|<[^>]*>|[a-z-]*:))?/i.exec(rest)![0].length
    else if (rest[0] === '\\') i += 2
    else if (rest[0] === '[') i += /^\[(?:\\[^]|[^\]\\])*\]?/.exec(rest)![0].length
    else i++
  }
  return steps * size
}

export function tooSlow(source: unknown, flags: unknown, length: unknown): string | undefined {
  if (mostSteps(String(source), String(flags), Number(length)) <= MOST) return undefined
  return `the regular expression /${String(source).slice(0, 80)}/ could take too long${Number(length) ? ` on a text of ${String(length)} characters` : ''}: repeat no groups and few things, use no \\1, or use includes, startsWith or split with a plain text`
}

/** What stands between slashes is read by the engine before anything in the program can look at it: so before it runs. */
export function slowLiteral(ast: unknown): { problem: string; line: number } | undefined {
  const open = [ast]
  while (open.length) {
    const node = open.pop()
    if (typeof node !== 'object' || node === null) continue
    const { type, regex, loc } = node as Partial<{
      type: string
      regex: { pattern: string; flags: string }
      loc: { start: { line: number } }
    }>
    const problem = type === 'Literal' && regex && tooSlow(regex.pattern, regex.flags, 0)
    if (problem) return { problem, line: loc?.start.line ?? 1 }
    open.push(...Object.values(node))
  }
  return undefined
}

/**
 * Put before a program, on its first line. These eight are all that hands an expression to the engine; `RegExp`, which makes
 * new ones, isn't there for the program (`code.ts`). They are changed for good, and by nothing the program could have
 * replaced: no names of its own (even `undefined` can be one) and no methods it can put others under.
 */
export const guard = (check: string) =>
  `(() => {
    const { defineProperty, getOwnPropertyDescriptor } = ({}).constructor;
    const check = ${check}, call = (() => {}).call, texts = "".constructor.prototype, regexes = /a/.constructor.prototype;
    const source = getOwnPropertyDescriptor(regexes, "source").get, flags = getOwnPropertyDescriptor(regexes, "flags").get;
    const lock = (on, name, value) => defineProperty(on, name, { value, writable: false, configurable: false });
    const calls = (own) => lock(own, "call", call);
    calls(source), calls(flags);
    const isRegex = (one) => { try { source.call(one); return one !== regexes } catch { return false } };
    for (const name of ["exec", "test"]) {
      const own = calls(regexes[name]);
      lock(regexes, name, function (given) {
        const text = \`\${given}\`;
        if (isRegex(this)) check(source.call(this), flags.call(this), text.length);
        return own.call(this, text);
      });
    }
    for (const name of ["match", "matchAll", "search", "split", "replace", "replaceAll"]) {
      const own = calls(texts[name]), compiles = name[0] === "m" || name === "search";
      lock(texts, name, function (given, ...more) {
        if (this === null || this === void 0) return own.call(this, given, ...more);
        const text = \`\${this}\`;
        const by = isRegex(given) || given === void 0 || !compiles ? given : \`\${given}\`;
        if (isRegex(by)) check(source.call(by), flags.call(by), text.length);
        else if (compiles && by !== void 0) check(by, "", text.length);
        return own.call(text, by, ...more);
      });
    }
    lock(regexes, "constructor", void 0);
  })();`.replace(/\n\s*/g, ' ')
