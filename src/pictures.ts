import { planSheet, type SheetOptions, type SheetPlan, type Size } from './sheet.js'

export { planSheet, type Caption, type Cell, type SheetOptions, type SheetPlan, type Size } from './sheet.js'

export interface Encoded {
  bytes: Uint8Array
  mimeType: string
}
export interface Picture extends Size {
  picture: string
  mimeType: string
  /** On split sheets, the numbers of the first and last pictures, counting from one. */
  first?: number
  last?: number
}

export type Draw = (plan: SheetPlan, bytesOf: (index: number) => Uint8Array) => Promise<Encoded>

/** Enough room for base64 within five million bytes. */
export const mostBytes = 3_500_000
export const smallPng = 500_000

const missing = 'unknown picture, made up, from another run or no longer kept. Get it from a tool in this run'

const MARK = 'picture-'
/** Ours by its name. Other data may have a field named picture, too, such as the address of a portrait. */
export const isPicture = (value: unknown): value is Picture =>
  !!value &&
  typeof value === 'object' &&
  'picture' in value &&
  typeof value.picture === 'string' &&
  value.picture.startsWith(MARK)

/** One per run. Keep this object alongside the saved run while it waits. */
export class Pictures {
  readonly #stored = new Map<string, { facts: Picture; bytes: Uint8Array; sheet: boolean }>()
  readonly #draw: Draw
  #run?: string
  #size = 0

  constructor(draw: Draw) {
    this.#draw = draw
  }

  get size() {
    return this.#size
  }

  /** A new run cannot inherit the pictures of another, even if the host reuses this object. */
  begin(saved?: string) {
    // An empty save can travel to a fresh host without taking a store along.
    const empty = saved === '' && !this.size
    if (!empty && this.#run !== saved)
      throw Error(
        'these pictures belong to another run or were lost. Keep the same Pictures with the save or start again with new Pictures',
      )
    return (this.#run ??= crypto.randomUUID())
  }

  add(image: Encoded & Size): Picture {
    return this.#store(image)
  }

  #store({ width, height, bytes, mimeType }: Encoded & Size, range?: Pick<Picture, 'first' | 'last'>): Picture {
    if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0) || !bytes.length)
      throw Error('give a picture nonempty bytes and a positive whole width and height')
    if (this.#size + bytes.length > 100_000_000 || this.#stored.size >= 1000)
      throw Error('too many pictures for one run. Request fewer or smaller pictures')
    const picture = MARK + crypto.randomUUID()
    const facts = { picture, width, height, mimeType, ...range }
    this.#stored.set(picture, { facts, bytes, sheet: !!range })
    this.#size += bytes.length
    return { ...facts }
  }

  get(value: unknown): Encoded & Size & { sheet: boolean } {
    if (!isPicture(value)) throw Error(missing)
    const entry = this.#stored.get(value.picture)
    if (!entry) throw Error(missing)
    const { facts, bytes } = entry
    if (
      Object.keys(value).length !== Object.keys(facts).length ||
      Object.entries(facts).some(([key, expected]) => (value as unknown as Record<string, unknown>)[key] !== expected)
    )
      throw Error('picture details changed. Pass the whole picture as the tool gave it')
    return { width: facts.width, height: facts.height, mimeType: facts.mimeType, bytes, sheet: entry.sheet }
  }

  /** Check even pictures nested in a result, a show or a tool argument. */
  check(value: unknown) {
    if (!value || typeof value !== 'object') return
    if (isPicture(value)) this.get(value)
    else for (const child of Object.values(value)) this.check(child)
  }

  async sheet(pictures: readonly Picture[], options?: SheetOptions): Promise<Picture | Picture[]> {
    if (!Array.isArray(pictures) || pictures.length > 256)
      throw Error('give sheet a list of 1 to 256 pictures from tools')
    const originals = pictures.map((one) => this.get(one))
    const plans = planSheet(originals, options)
    const pages: Picture[] = []
    for (const plan of plans) {
      const encoded = await this.#draw(plan, (i) => originals[i]!.bytes)
      if (encoded.bytes.length > mostBytes) throw Error('sheet exceeds the image byte limit. Use a smaller longest')
      const range = plans.length > 1 ? { first: plan.cells[0]!.index + 1, last: plan.cells.at(-1)!.index + 1 } : {}
      pages.push(this.#store({ ...encoded, width: plan.width, height: plan.height }, range))
    }
    return pages.length === 1 ? pages[0]! : pages
  }
}

/** Measure in the actual font. Never squeeze the letters or cut a grapheme in half. */
export async function shorten(
  text: string,
  width: number,
  measure: (value: string) => number | Promise<number>,
): Promise<string> {
  const clean = text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()
  if (!clean) return ''
  const letters: string[] = []
  for (const { segment } of new Intl.Segmenter('en').segment(clean)) {
    if (letters.length >= 512 || segment.length > 32) break
    letters.push(segment)
  }
  if (letters.join('') === clean && (await measure(clean)) <= width) return clean
  let low = 0,
    high = letters.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if ((await measure(letters.slice(0, mid).join('') + '…')) <= width) low = mid
    else high = mid - 1
  }
  return letters.slice(0, low).join('') + '…'
}
