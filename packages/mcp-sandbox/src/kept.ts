/** Runs that wait for an answer, kept in this process: a client gets only a name for one. */
import type { Pictures } from 'madmanscript/pictures'
import type { SavedRun } from 'madmanscript'

/** Letters of all of them together; then the oldest go first. */
const MOST = 200_000_000

export class Kept {
  /** As JSON: so its size is known, and nobody changes one. The oldest is first. */
  readonly #runs = new Map<string, { json: string; until: number; pictures?: Pictures; size: number }>()
  #size = 0

  constructor(
    private readonly milliseconds: number,
    private readonly most = MOST,
  ) {}

  put(run: SavedRun, pictures?: Pictures): string {
    const id = crypto.randomUUID()
    const json = JSON.stringify(run)
    const size = json.length + (pictures?.size ?? 0)
    this.#runs.set(id, { json, pictures, size, until: Date.now() + this.milliseconds })
    this.#size += size
    for (const [old, { until }] of this.#runs) {
      // The new one stays, however large it is.
      if (old === id || (until > Date.now() && this.#size <= this.most)) break
      this.#drop(old)
    }
    return id
  }

  /** Only once: who sends the same answer again would have the tools behind it called again. */
  take(id: string): { run: SavedRun; pictures?: Pictures } | undefined {
    const found = this.#runs.get(id)
    this.#drop(id)
    return found && found.until > Date.now()
      ? { run: JSON.parse(found.json) as SavedRun, pictures: found.pictures }
      : undefined
  }

  #drop(id: string) {
    this.#size -= this.#runs.get(id)?.size ?? 0
    this.#runs.delete(id)
  }
}
