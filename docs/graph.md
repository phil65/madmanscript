# Graphs

> A trial, in the repository only: it isn't in the package on npm. Here it is `src/graph.ts`.

`src/graph.ts` joins files that declare `input` and `gives`. The graph is plain data; it is checked as a whole before
anything runs. As the same input always gives the same, programs run side by side and results are kept.

```ts
import { memoryStore, openGraph, workers } from '../src/graph.js'

const graph = await openGraph(
  {
    input: { plots: { type: 'integer', minimum: 2 } },
    nodes: {
      layout: { file: 'layout.ts', input: { plots: { from: 'input.plots' } } },
      house: { file: 'house.ts', each: 'plot', by: 'id', input: { plot: { from: 'layout.plots' } } },
      village: { file: 'village.ts', set: { season: 'winter' }, input: { houses: { from: 'house.house' } } },
    },
    gives: { picture: 'village.svg' },
  },
  { files: { 'layout.ts': text, … }, timeout: 2000, most: 1_000_000 },
)
const { value, report } = await graph.run({ plots: 24 }, { seed: 'monday' }) // value.picture
```

| In a node | |
| --- | --- |
| `file`, `set?` | which of `files`, and its options |
| `input?` | for each input a value, or `{ from: 'node.port' }`; `input.name` is what the graph is given |
| `each?` | an input that is given a list: the file runs once for each item, and its ports become lists in the same order |
| `by?` | a field of the item that its seed goes by, instead of its place: then taking one out changes no other |

`openGraph` also takes `functions`, `kinds` and `refuse`, as `openFile` does. Files that `ask`, `show` or use `tools` can't be in
a graph. It throws a `GraphError` whose `faults` has everything that is wrong: `village.houses: layout.plots doesn't fit: each: it is
"object", but "house" is taken`.

| On the graph | |
| --- | --- |
| `graph.input`, `graph.gives` | what it takes and gives, as of a file |
| `graph.order` | the nodes, each after those it needs |
| `graph.maybe` | what the schemas leave open, such as 0 to 100 into 0 to 50: that is checked while running |
| `graph.run(input, …)` | `{ value, report }`; `report.nodes.house` is `{ ran: 1, kept: 23, starts: 1, ms: 40 }` |

| Option of `run` | |
| --- | --- |
| `seed?` | each node, and each item of `each`, gets one of its own from it |
| `want?` | which of `gives`: only what those need is run |
| `store?` | keeps results by a hash of file, input, options, seed, `most` and `refuse`: `memoryStore(letters)`, or anything with `get` and `set` |
| `version?` | goes into that hash: another one when your `functions` or `kinds` changed |
| `runner?` | where programs run; without one here, one after the other |
| `batch?` | how many items of an `each` one start may make. For hundreds of tiny programs, where starting takes longer than running |
| `signal?` | cancels |

When a program fails, the error says node, item and line (`house[2] (north-2), house.ts line 12: …`), and the rest is finished as far
as it doesn't need that: `error.result`.

**Workers.** The module of the worker is yours, so it can have the same functions and kinds:

```ts
// house.worker.ts
serveJobs({ functions, kinds })

// where the graph runs
const runner = workers(() => new Worker(new URL('./house.worker.ts', import.meta.url), { type: 'module' }), { size: 4 })
await graph.run(input, { runner, store })
runner.close() // they stay until then
```

A worker that hangs beyond all time limits (and `grace`, 2000 ms) is ended, and another one takes its place. Any `{ atOnce, run(job,
signal) }` is a runner; a job is plain data.

`fits(from, to)` compares two ports: `{ fits: 'yes' }`, or `'maybe'` or `'no'` with `why`.

Try it: `bun examples/graph/run.ts street.svg`.
