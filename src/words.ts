/** Words for messages about what somebody has written. */

/** A value as it would stand in a file, short. */
export function got(value: unknown): string {
  if (value === undefined) return 'nothing'
  try {
    return (JSON.stringify(value) ?? String(value)).slice(0, 60)
  } catch {
    // It contains itself, or a number JSON doesn't have.
    return 'something no file can hold'
  }
}

export const joined = (parts: readonly string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} or ${parts.at(-1)}`

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** The most similar of `candidates`: parts of the word first, then few typing errors. */
export function closest(word: string, candidates: Iterable<string>, max = 3): string[] {
  const a = word.toLowerCase()
  if (!a) return []
  return [...new Set(candidates)]
    .filter(Boolean)
    .map((text) => {
      const b = text.toLowerCase()
      const inside = Math.min(a.length, b.length) >= 3 && (a.includes(b) || b.includes(a))
      return { text, score: inside ? 0.2 : distance(a, b) / Math.max(a.length, b.length) }
    })
    .filter(({ score }) => score <= 0.45)
    .sort((x, y) => x.score - y.score)
    .slice(0, max)
    .map(({ text }) => text)
}

/** Levenshtein distance. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)))
    }
    row = next
  }
  return row[b.length]!
}
