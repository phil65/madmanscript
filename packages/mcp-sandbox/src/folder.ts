/** One folder for programs, as `tools.files.…`: they reach nothing outside of it, also not by a link in it. */
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fail } from 'madmanscript'
import type { Upstreams, UpstreamTool } from './upstream.js'

export interface FolderOptions {
  /**
   * `ask` (the default): a new file is written at once, and one that is there is only replaced after the user's yes.
   * `free`: never asks. `never`: there is no `write`.
   */
  write?: 'ask' | 'free' | 'never'
}

/** Of one `list`. */
const MOST_FILES = 5000
const text = { type: 'string' }
const path = { type: 'string', description: 'Relative to the folder, such as reports/may.json' }

const describe = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  more: Partial<UpstreamTool> = {},
): UpstreamTool => ({
  name: `files.${name}`,
  tool: {
    name,
    description,
    inputSchema: { type: 'object', properties, required } as UpstreamTool['tool']['inputSchema'],
    annotations: { readOnlyHint: name !== 'write' },
  },
  ...more,
})

const isMissing = (error: unknown) => (error as { code?: string }).code === 'ENOENT'

export async function folderTools(folder: string, { write = 'ask' }: FolderOptions = {}): Promise<Upstreams> {
  const root = await realpath(folder)
  const isInside = (one: string) => one === root || one.startsWith(root.endsWith(sep) ? root : root + sep)
  const nameOf = (one: string) => relative(root, one).split(sep).join('/')

  /** Where it really is, or would be: the part of the way that is there already may lead out by a link. */
  async function placeOf(given: unknown): Promise<string> {
    if (typeof given !== 'string') throw fail("the path is missing: { path: 'reports/may.json' }")
    const outside = fail(`"${given}" is outside of the folder: programs reach only what is in it`)
    const wanted = resolve(root, given)
    if (!isInside(wanted)) throw outside
    let there = wanted
    while (true) {
      try {
        const real = await realpath(there)
        if (!isInside(real)) throw outside
        return join(real, relative(there, wanted))
      } catch (error) {
        if (!isMissing(error)) throw error
        // A link to nowhere is missing and there at once: writing would follow it.
        const names = await readdir(dirname(there)).catch(() => [])
        if (names.some((name) => join(dirname(there), name) === there)) throw outside
        there = dirname(there)
      }
    }
  }
  /** Without where the folder is: that is nobody's business in there. */
  const tell = (given: unknown, error: unknown): Error => {
    const { code } = error as { code?: string }
    if (code === undefined) return error as Error
    const why: Record<string, string> = { ENOENT: 'is not there', EISDIR: 'is a folder', ENOTDIR: 'is no folder' }
    return fail(`"${String(given)}" ${why[code] ?? `failed (${code})`}`)
  }

  async function read({ path: given, from = 1, lines }: { path: string; from?: number; lines?: number }) {
    try {
      const bytes = await readFile(await placeOf(given))
      let all: string
      try {
        all = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        throw fail(`"${given}" is no text`)
      }
      if (from === 1 && lines === undefined) return all
      return all
        .split('\n')
        .slice(from - 1, lines === undefined ? undefined : from - 1 + lines)
        .join('\n')
    } catch (error) {
      throw tell(given, error)
    }
  }
  async function list({ path: given = '.', deep = false }: { path?: string; deep?: boolean } = {}) {
    try {
      const start = await placeOf(given)
      const found: { path: string; bytes?: number; folder?: true }[] = []
      const open = [start]
      while (open.length) {
        const at = open.shift()!
        for (const entry of (await readdir(at, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
          if (found.length >= MOST_FILES) throw fail(`more than ${MOST_FILES} files: list a folder further in`)
          const one = join(at, entry.name)
          if (entry.isDirectory()) {
            found.push({ path: nameOf(one), folder: true })
            if (deep) open.push(one)
          } else if (entry.isFile()) found.push({ path: nameOf(one), bytes: (await stat(one)).size })
        }
      }
      return found
    } catch (error) {
      throw tell(given, error)
    }
  }
  async function put({ path: given, text: content, replace }: { path: string; text: string; replace?: boolean }) {
    if (typeof content !== 'string') throw fail("text must be a text: { path: 'a.json', text: JSON.stringify(data) }")
    try {
      const place = await placeOf(given)
      await mkdir(dirname(place), { recursive: true })
      // Without `replace` it fails for one that is there, also when that has come up only now.
      await writeFile(place, content, { flag: replace === true ? 'w' : 'wx' })
      return { path: nameOf(place), bytes: Buffer.byteLength(content) }
    } catch (error) {
      if ((error as { code?: string }).code === 'EEXIST')
        throw fail(`"${given}" is there already: replace: true puts the new text in its place, or take another name`)
      throw tell(given, error)
    }
  }

  const lines = { type: 'integer', minimum: 1 }
  return {
    tools: { files: { read, list, ...(write !== 'never' && { write: put }) } },
    list: [
      describe(
        'list',
        'What is in the folder, or with deep in all below it. Gives a list of { path, bytes } and { path, folder: true }',
        { path, deep: { type: 'boolean' } },
        [],
      ),
      describe('read', 'Gives the text of a file as a string, or only some lines of it', { path, from: lines, lines }, [
        'path',
      ]),
      ...(write === 'never'
        ? []
        : [
            describe(
              'write',
              `Writes a new text file; with replace: true also in the place of one that is there${write === 'ask' ? ', which asks the user first' : ''}. Good for large results that a later program needs. Gives { path, bytes }`,
              { path, text, replace: { type: 'boolean' } },
              ['path', 'text'],
              {
                asks: (input) => write === 'ask' && (input as { replace?: unknown } | undefined)?.replace === true,
              },
            ),
          ]),
    ],
  }
}
