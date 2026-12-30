/** The same street without a graph: `Promise.all`, the same workers and the same store. */
import type { Runner, Store } from '../../src/graph.js'

interface Plot {
  id: string
  width: number
  depth: number
  floors: number
}
interface Settings {
  files: Record<string, string>
  runner: Runner
  store?: Store
  season?: string
}

export async function street(input: unknown, { files, runner, store, season = 'summer' }: Settings) {
  let ran = 0
  const run = async (name: string, given: unknown, seed: string, set = {}) => {
    const items = [{ input: JSON.stringify(given), seed: `0/${seed}` }]
    const job = { text: files[`${name}.step.ts`]!, items, set, timeout: 5000, most: 2_000_000 }
    const key = JSON.stringify(job)
    const kept = await store?.get(key)
    if (kept !== undefined) return JSON.parse(kept)
    ran++
    const [result] = (await runner.run(job))!
    await store?.set(key, result!)
    return JSON.parse(result!)
  }
  const { plots, length, bend } = await run('layout', input, 'layout')
  const houses = await Promise.all(
    plots.map(async ({ id, width, depth, floors }: Plot) => {
      const { house } = await run('house', { plot: { width, depth, floors } }, `house/${id}`)
      return house
    }),
  )
  const { svg, about } = await run('village', { length, bend, plots, houses }, 'village', { season })
  return { value: { picture: svg, about }, ran }
}
