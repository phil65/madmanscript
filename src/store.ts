/** Results that were made already, by a hash of all they come from. */

/** `get` and `set` may answer later, as a database does. */
export interface Store {
  get(key: string): string | undefined | Promise<string | undefined>
  set(key: string, result: string): unknown
}

/** Forgets what was not asked for the longest once it holds more than so many letters. */
export function memoryStore(most = 50_000_000): Store {
  const all = new Map<string, string>()
  let held = 0
  const drop = (key: string) => {
    held -= key.length + (all.get(key)?.length ?? -key.length)
    all.delete(key)
  }
  return {
    get: (key) => {
      const found = all.get(key)
      if (found === undefined) return undefined
      all.delete(key)
      all.set(key, found)
      return found
    },
    set: (key, result) => {
      drop(key)
      all.set(key, result)
      held += key.length + result.length
      while (held > most) drop(all.keys().next().value!)
    },
  }
}

/** The text itself where there is no hash: a page that comes neither by https nor from localhost. */
export async function hashOf(text: string): Promise<string> {
  const { subtle } = crypto as { subtle?: SubtleCrypto }
  if (!subtle) return text
  const bytes = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
