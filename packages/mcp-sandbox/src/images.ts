import type { CallToolResult } from '@modelcontextprotocol/server'
import { type Encoded, type Picture, Pictures } from 'madmanscript/pictures'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function handle(value: unknown): value is Picture {
  return record(value) && typeof value.picture === 'string'
}
function contains(value: unknown): boolean {
  return handle(value) || (!!value && typeof value === 'object' && Object.values(value).some(contains))
}

function image({ bytes, mimeType }: Encoded) {
  return {
    type: 'image' as const,
    mimeType,
    data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
  }
}

/** Only after confirmation, immediately before sending the arguments upstream. */
export function argumentsOf(input: Record<string, unknown>, pictures?: Pictures) {
  if (!pictures || !contains(input)) return input
  let total = 0
  function expand(value: unknown): unknown {
    if (handle(value)) {
      const original = pictures!.get(value)
      total += original.bytes.length
      if (total > 100_000_000) throw Error('tool arguments exceed 100 million image bytes. Send fewer pictures')
      return image(original)
    }
    if (Array.isArray(value)) return value.map(expand)
    if (record(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v)]))
    return value
  }
  return expand(input) as Record<string, unknown>
}

/** Some servers put the same image in both forms of the answer. */
function collect(value: unknown, images: Set<string>) {
  if (!value || typeof value !== 'object') return
  if (record(value) && value.type === 'image' && typeof value.data === 'string') images.add(value.data)
  else for (const child of Object.values(value)) collect(child, images)
}

/** Keep text in order and preserve any structured facts beside the images. */
export async function received({ content = [], structuredContent }: CallToolResult, pictures?: Pictures) {
  const images = new Set<string>()
  collect(content, images)
  const mixed = images.size > 0
  collect(structuredContent, images)
  if (!images.size) return structuredContent
  if (!pictures) throw Error('this tool gives pictures. Pass pictures: new Pictures(draw) to start')
  const { readImage } = await import('./draw.js')
  const known = new Map<string, Picture>()
  for (const data of images) {
    if (data.length > 135_000_000) throw Error('picture too large. Request a smaller picture')
    known.set(data, pictures.add(await readImage(Buffer.from(data, 'base64'))))
  }
  // Some servers repeat the image or its data in structuredContent.
  function replace(value: unknown): unknown {
    if (typeof value === 'string') return known.get(value) ?? value
    if (Array.isArray(value)) return value.map(replace)
    if (!record(value)) return value
    if (value.type === 'image' && typeof value.data === 'string' && known.has(value.data)) return known.get(value.data)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v)]))
  }
  if (!mixed) return replace(structuredContent)
  const parts = content.map((block) => replace(block.type === 'text' ? block.text : block))
  if (structuredContent !== undefined) return { content: parts, structuredContent: replace(structuredContent) }
  return parts.length === 1 ? parts[0] : parts
}

const textOf = (value: unknown) => (typeof value === 'string' ? value : (JSON.stringify(value) ?? 'null'))

/** Progress can carry only text. Keep the final version of each picture display for the answer. */
export class Displays {
  constructor(
    readonly pictures = new Pictures(async (plan, bytesOf) => (await import('./draw.js')).draw(plan, bytesOf)),
  ) {}
  readonly #shown = new Map<string, unknown>()

  show(id: string, data: unknown) {
    if (contains(data)) this.#shown.set(id, data)
    else this.#shown.delete(id)
  }

  async result(value: unknown): Promise<CallToolResult> {
    if (!this.#shown.size && !contains(value)) {
      return { content: [{ type: 'text', text: textOf(value) }], ...(record(value) && { structuredContent: value }) }
    }
    const content: CallToolResult['content'] = []
    const shown = [...this.#shown.values()]
    const text = (item: unknown) => content.push({ type: 'text', text: textOf(item) })
    let total = 0
    const emit = async (item: unknown): Promise<void> => {
      if (handle(item)) {
        const original = this.pictures.get(item)
        const sent = original.sheet ? original : await (await import('./draw.js')).forResult(original)
        total += sent.bytes.length
        if (total > 75_000_000) throw Error('too many picture bytes in one result. Return fewer or smaller sheets')
        if (item.first)
          text(item.first === item.last ? `Picture ${item.first}` : `Pictures ${item.first} to ${item.last}`)
        content.push(image(sent))
      } else if ((Array.isArray(item) || record(item)) && contains(item)) {
        for (const child of Object.values(item)) await emit(child)
      } else if (item !== undefined) text(item)
    }
    for (const one of shown) await emit(one)
    if (contains(value)) await emit(value)
    else if (value !== undefined && value !== null) text(value)
    const structuredContent = shown.length ? { shown, result: value } : record(value) ? value : { result: value }
    return { content, structuredContent }
  }
}
