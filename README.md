# madmanscript

**A program in one file that says what it is, runs without any reach, and can talk to whoever is in front of it.**

An agent (or a person) writes the file. A host reads what it is and what can be set, runs it, and hands in the only
functions it may call. While it runs, the program can show things, ask questions and call tools. The host gets that as
plain events, so the front end can be a page, a terminal, an MCP client or another agent.

> A trial: private, not on npm, and the API may change any day.

```ts
// trip.ask.ts
export const meta = { about: 'Plans a day trip' } as const

export const options = {
  choices: { type: 'integer', minimum: 1, maximum: 5, default: 2 },
} as const

export default async function trip(input, dice, set) {
  const wish = await ask('Where would you like to go?', {
    city: { type: 'string', minLength: 2 },
    mood: { type: 'string', enum: ['lazy', 'active'], default: 'lazy' },
  })
  if (!wish) return null // declined

  const status = show(`Looking at the weather in ${wish.city} …`)
  const weather = await tools.weather({ city: wish.city })
  status.update(`${wish.city}: ${weather.sky}`)

  return { ...wish, sky: weather.sky, ideas: set.choices }
}
```

```ts
import { openFile } from 'madmanscript'

const file = await openFile(text, { timeout: 2000, most: 100_000 })

const run = file.start(null, {
  set: { choices: 3 },
  tools: { weather: async ({ city }) => ({ sky: 'sun' }) },
  on: (event) => {
    if (event.type === 'show') console.log(event.data)
    if (event.type === 'ask') run.answer(event.id, { city: 'Kiel' })
  },
})
await run.result // { city: 'Kiel', mood: 'lazy', sky: 'sun', ideas: 3 }
```

Try it in a terminal; `--step` asks before every tool call:

```bash
bun install
bun examples/terminal.ts examples/trip.ask.ts --step
```

**Contents:** [The file](#the-file) · [Opening](#opening-a-file) · [Making data](#making-data-make) ·
[Graphs](#graphs) · [Talking](#talking-start) · [A2UI](#a2ui) · [MCP](#mcp) · [Errors](#errors) · [Smaller pieces](#smaller-pieces) ·
[Limits](#limits) · [Not there yet](#not-there-yet)

## The file

| Export | What it is |
| --- | --- |
| `meta` | what the file is, as plain data. Optional; the host decides what has to be in it |
| `options` | what can be set, by name, each with a default. Optional |
| `input`, `gives` | what the function gets and gives back, by name. Optional |
| `default` | one function `(input, dice, set)` that gives back plain data |

By convention the ending says what kind of file it is (`chair.prop.ts`, `trip.ask.ts`): what the function gets and has to
give back. The guide for writers, to hand to an agent: [docs/files.md](docs/files.md).

What is there inside:

| Name | What it does | Where |
| --- | --- | --- |
| `set` | every option, as it is set or else its default | everywhere |
| `dice` | chance by name: `between`, `whole`, `pick`, `chance` | everywhere |
| your `functions` | what the host lets it call; they answer at once | everywhere |
| `ask(message, fields?, { view }?)` | waits for an answer; gives the values, or `null` when declined | `start` |
| `show(data, { view }?)` | shows something and goes on; `.update(data)` changes it | `start` |
| `tools.name(input)` | calls a tool of the host and waits | `start` |

No imports, network, files, clock or `Math.random`.

## Opening a file

```ts
const file = await openFile(text, options)
```

| Option | |
| --- | --- |
| `timeout` | milliseconds of computing for one run |
| `most` | bytes of what comes back, and of each thing that is shown, asked or handed to a tool |
| `functions?` | what the file may call: functions, objects of them, and `lazy(() => …)` for a field worked out when read |
| `exports?` | names of further constants this kind of file may have; they are in `file.constants`. With `input` or `gives` among them, these are left to you |
| `kinds?` | what `{ kind: 'house' }` in `input` and `gives` means: `{ house: (value) => faults }`, a list of texts, empty when all is well |
| `helpers?`, `refuse?` | functions for one `make` only that know their line; names to refuse, with the reason |

| On the file | |
| --- | --- |
| `file.meta`, `file.constants` | as written in the file; unchecked |
| `file.options`, `file.schema` | what can be set, and the same as a JSON Schema: for a form, or as a tool's input |
| `file.input`, `file.gives` | what it takes and gives, if it says so |
| `file.globals` | the names it uses and doesn't declare |
| `file.lineOf(name, field?)` | the line of a constant, for messages of your own |
| `file.make(input, …)` | runs it and gives back the result |
| `file.together(items, …)` | many in one start, if possible |
| `file.start(input, …)` | runs it and lets it talk |

## Making data: `make`

For files that only make something: a chair, a pattern, a drawing.

```ts
await file.make({ width: 800 }, { set: { count: 5 }, seed: 'monday' })
```

**The same input, options and seed give the same data**, in a browser as on a server. Takes `set`, `seed` (or `roll`, your
own number for each name), `timeout`, `signal`, and `more` and `help` for hosts with helpers.

When the file declares `input` or `gives`, both are checked, and `input` gets its defaults. What doesn't fit is a `CodeError` such as
`its input: plot.width must be a number from 6, got 4`, with the line of the declaration. The same goes for `start`.

**Many small ones.** A start takes a millisecond or more, often longer than a small program itself. `file.together([{ input, seed }, …],
{ set })` makes a list in one start, each as `make` would, or gives back `undefined` when it can't: one fails, all need more than the
time of one run, or it can't be sure that nothing is left for the next: files with `try`, `async` or promises, or that use or change unusual
built-in things. (A file that hides such a name, as in `Object['is' + 'Frozen']`, can get other results this way.) Then `make` them one by one.

## Graphs

`madmanscript/graph` joins files that declare `input` and `gives`. The graph is plain data; it is checked as a whole before
anything runs. As the same input always gives the same, programs run side by side and results are kept.

```ts
import { memoryStore, openGraph, workers } from 'madmanscript/graph'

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

## Talking: `start`

```ts
const run = file.start(input, { set, seed, timeout, tools, confirm, on, saved })
```

| Option | |
| --- | --- |
| `tools` | functions with one input, sync or async, also in groups: `{ github: { list_issues: async (input) => … } }` |
| `confirm` | `(name, input) => boolean`: which calls wait for a yes. `() => true` is going step by step |
| `on` | gets every event |
| `saved` | goes on with a saved run |

| On the run | |
| --- | --- |
| `run.result` | a promise of what the file gives back |
| `run.answer(id, value?)` | answers a question, or lets a waiting call go on. Gives back what is wrong; then it stays open |
| `run.decline(id)` | no answer: `ask` gives `null`, a call fails with "… was declined" |
| `run.turn()` | for hosts that take turns: resolves with all open questions once the program only waits, with `[]` when it is over |
| `run.save()` | all it was told so far, as plain JSON |
| `run.stop()` | ends it |

### Events

Plain JSON, each with an `id`; `line` is the line in the file.

| `type` | Fields | What to do |
| --- | --- | --- |
| `show` | `data`, `view?`, `update?` | show it; with `update` it takes the place of the same `id` |
| `ask` | `message`, `schema`, `fields`, `view?` | `answer(id, values)` or `decline(id)` |
| `call` | `name`, `input`, `waits?` | nothing, or with `waits`: `answer(id)` or `decline(id)` |
| `done` | `value`, `error` or `declined` | close the question or the call |

### Questions

`fields` are written like options, but may be free texts and need no default. Without any it is a yes or no.

```ts
await ask('Delete all of it?') // {} or null

await ask('What should it be?', {
  name: { type: 'string', minLength: 2, maxLength: 40, title: 'Name', description: 'As on the door' },
  day: { type: 'string', format: 'date' }, // or 'email', 'uri'
  size: { type: 'string', enum: ['small', 'large'], default: 'small' },
  extras: { type: 'array', items: { type: 'string', enum: ['milk', 'sugar'] } },
  count: { type: 'integer', minimum: 1, maximum: 9 }, // or 'number'
  gift: { type: 'boolean', default: false },
  note: { type: 'string', optional: true },
})
```

The host checks the answer, not the program: `run.answer` gives back a list such as
`[{ field: 'count', message: 'count must be a whole number from 1 up to 9, got 12' }]`, and an empty one when all is well.

### Waiting, saving, going on

A program is the same for the same answers, so **a run is nothing but the answers it got**:

- **Waiting costs nothing and has no limit.** When the time is over while something is open, the program is given up. With
  the next answer it runs again from the start, with all it was told before. No tool is called twice and no event told
  twice. So `timeout` is only about computing.
- **`run.save()` is small, readable JSON** (names, inputs and answers) and goes on in another process or on another day:
  `file.start(input, { …, saved })`, with the same file, input, options and seed. All events are told again, so that a
  new page can draw everything. If the file is another one by now, the run says so.
- A tool that was still under way when a run was saved is called again.

## A2UI

JSON Schema says what an answer has to be; [A2UI](https://a2ui.org) (v1.0) is one way to draw it. It is optional:

```ts
import { answerIn, surfaceOf } from 'madmanscript/a2ui'

const views = new Map() // one for each run

// A show or ask event: messages for any A2UI renderer
const messages = surfaceOf(event, views)

// What the renderer sends back when a button is pressed: action.surfaceId is the id of the question
if (action.name === 'answer') run.answer(action.surfaceId, answerIn(fields, action.context))
if (action.name === 'decline') run.decline(action.surfaceId)
```

Every question gets a form this way, without the program knowing of A2UI. A program can also bring its own surface as
`view`; hosts that can't draw one ignore it. `data` is then what the surface is bound to, and `update` changes only that:

```ts
const bar = show({ done: 0 }, { view: [{ id: 'root', component: 'Slider', max: 100, value: { '@path': '/done' } }] })
bar.update({ done: 40 })
```

The view of an `ask` needs buttons with the events `answer` (its `context` has the values by field) and `decline`.

## MCP

**[packages/mcp-sandbox](packages/mcp-sandbox/README.md)** serves files as MCP tools, and gives them the tools and events of other
servers. There is no MCP in the core, but the shapes are the same:

- **An MCP server's tools as `tools`:** `{ [name]: (input) => client.callTool({ name, arguments: input }) }`.
- **A question as an MCP elicitation:** `{ message: event.message, requestedSchema: event.schema }`.
- **A file as an MCP tool:** its name, `meta.about` as the description, `file.schema` as the input schema.

**[packages/decide](packages/decide/README.md)** adds browser-safe, zero-dependency semantic combinators over decision models
(`filter`, `findBest`, `rank`, `route`, `tournament`, `improve`), compatible with `acp-web`'s `client.decide` and OpenRouter's
`POST /decisions`.

## Errors

Messages are written for whoever wrote the file, mostly an agent: what is wrong, and what to write instead.

- **`CodeError`**: the file can't be read or its program failed. `line` is the line in the file as written; `kind` is
  `read` (it never ran), `run`, or `endless` (it took too long).
- **`OptionsError`**, a `CodeError`: the options are declared wrong, or `set` doesn't fit. `faults` has all of them.
- **`fail(message)`**: throw it in a function of the host for an error the program can catch and that reads as written.

## Smaller pieces

| Import | What it is |
| --- | --- |
| `generatorOf(text, options)` | reads and runs a file in single steps (`constants`, `make`, `lineOf`), for words of your own |
| `codeOf(text, options)` | a bare program without exports and dice, as agents write them for one use. Gives `{ value, logs }` |
| `optionsIn`, `optionFaults`, `valuesOf`, `schemaOf` | check what a file declares, check and fill in what is set, as a JSON Schema |
| `chance(seed, name)` | the number behind the dice |
| `madmanscript/options` | options and dice alone, without the interpreter: for a page that only shows a form |

```ts
const run = codeOf('return house.rooms.map((room) => twice(room))', { timeout: 1000, most: 10_000 })
await run({ functions: { twice: (n) => n * 2 }, data: { house: { rooms: [1, 2] } } }) // { value: [2, 4], logs: [] }
```

## Limits

- **Memory isn't bounded**, and a run shares the thread of its host. For programs of strangers on a server, run it in a
  process of its own that can be killed.
- What comes back is a claim: check it like anything from outside.
- At most 1000 calls and questions and 1000 shown things in one run, 12 options, 150,000 letters in a file.
- It is JavaScript with types that are left out, not all of it: no `enum`, decorators, `#private`, `RegExp(…)`.

[psychoscript](https://github.com/anomalyco/psychoscript) runs the programs. Only `src/code.ts` knows it and none of its
types are in the API, so another interpreter could take its place. Why things are as they are: [docs/design.md](docs/design.md).

## Not there yet

- Types for `ask`, `show`, `tools` and `dice` in an editor.
- `needs` in `meta` (which tools a file wants) counts only in mcp-sandbox.
