# madmanscript

**A program in one file that says what it is, runs without any reach, and can talk to whoever is in front of it.**

An agent (or a person) writes the file. A host reads what it is and what can be set, runs it, and hands in the only
functions it may call. While it runs, the program can show things, ask questions and call tools. The host gets that as
plain events, so the front end can be a page, a terminal, an MCP client or another agent.

```bash
npm install madmanscript # or: bun add madmanscript
```

For Node, Bun and browsers. Before 1.0 a minor version may change the API.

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

Try it in a terminal, in a clone of this repository; `--step` asks before every tool call:

```bash
bun install
bun examples/terminal.ts examples/trip.ask.ts --step
```

**Contents:** [The file](#the-file) · [Opening](#opening-a-file) · [Making data](#making-data-make) ·
[Talking](#talking-start) · [MCP](#mcp) · [Errors](#errors) · [Smaller pieces](#smaller-pieces) ·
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
| `optionFields?` | further fields an option may have, each with its check: [Your own fields](#your-own-fields-of-an-option) |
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

**Give the parameters of your `functions` a type**, best `unknown`: `{ measure: (text: unknown) => … }`. Without one TypeScript takes
them for `never`, which fits everywhere, so a mistake in what you do with them still compiles. What comes is whatever the
program wrote.

**Most hosts need only `openFile`.** To check a file's constants yourself, or to put your own words to what is wrong, take
[`generatorOf`](#in-single-steps-generatorof).

### Your own fields of an option

A host can let options say more, for instance which outer measure a number is. Each field comes with a check that gives back what is
wrong, or nothing. It is called only where the field is set, and sees the option and all the others:

```ts
const file = await openFile(text, {
  ...limits,
  optionFields: {
    axis: (axis, { name, option, options }) => {
      if (option.type !== 'number') return 'only a number can have an axis'
      if (axis !== 'width' && axis !== 'height') return 'axis must be "width" or "height"'
      const other = Object.keys(options).find((one) => one !== name && (options[one] as { axis?: unknown }).axis === axis)
      return other && `"${other}" already has axis "${axis}"`
    },
  },
})
```

Such a field is in `file.options` and `file.schema` as it was written. The type `Option` doesn't know it; for your own code that is
`type MyOption = Option & { axis?: 'width' | 'height' }`.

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

## MCP

**[packages/mcp-sandbox](packages/mcp-sandbox/README.md)** serves files as MCP tools, and gives them the tools and events of other
servers. There is no MCP in the core, but the shapes are the same:

- **An MCP server's tools as `tools`:** `{ [name]: (input) => client.callTool({ name, arguments: input }) }`.
- **A question as an MCP elicitation:** `{ message: event.message, requestedSchema: event.schema }`.
- **A file as an MCP tool:** its name, `meta.about` as the description, `file.schema` as the input schema.

## Errors

Messages are written for whoever wrote the file, mostly an agent: what is wrong, and what to write instead.

- **`CodeError`**: the file can't be read or its program failed. `line` is the line in the file as written; `kind` is
  `read` (it never ran), `run`, or `endless` (it took too long).
- **`OptionsError`**, a `CodeError`: the options are declared wrong, or `set` doesn't fit. `faults` has all of them.
- **`fail(message)`**: throw it in a function of the host for an error the program can catch and that reads as written.

## Smaller pieces

| Import | What it is |
| --- | --- |
| `generatorOf(text, options)` | reads and runs a file [in single steps](#in-single-steps-generatorof) |
| `codeOf(text, options)` | a bare program without exports and dice, as agents write them for one use. Gives `{ value, logs }` |
| `optionsIn`, `optionFaults`, `valuesOf`, `schemaOf` | check what a file declares (`optionsIn(value, optionFields)`), check and fill in what is set, as a JSON Schema |
| `chance(seed, name)` | the number behind the dice |
| `madmanscript/options` | options and dice alone, without the interpreter: for a page that only shows a form |

```ts
const run = codeOf('return house.rooms.map((room) => twice(room))', { timeout: 1000, most: 10_000 })
await run({ functions: { twice: (n) => n * 2 }, data: { house: { rooms: [1, 2] } } }) // { value: [2, 4], logs: [] }
```

### In single steps: `generatorOf`

For a host whose files have constants of their own, or whose dice and messages are its own. Nothing is checked here but that the
file can be read:

```ts
import { chance, CodeError, generatorOf } from 'madmanscript'

const text = `export const clip = { seconds: 8 }
export default function frame(t, dice) { return { x: t * 10, y: dice.whole('y', 0, 100) } }`

const file = generatorOf(text, { timeout: 1000, most: 10_000, functions: { twice: (n: number) => n * 2 } })

const { clip } = await file.constants(['clip']) // those of these names that it has
if (!((clip as { seconds: number }).seconds > 0))
  throw new CodeError('clip.seconds must be above 0', file.lineOf('clip', 'seconds'), 'read')

await file.make(0.5, (name) => chance('monday', name)) // the input, and a number from 0 to 1 for each name that is rolled
```

`make` takes `settings` as a third argument's field, what the function gets as `set`. `file.together` and `file.globals()` are there,
too. Options that a file declares go through `optionsIn` and `valuesOf`.

## Limits

- **Memory isn't bounded**, and a run shares the thread of its host. For programs of strangers on a server, run it in a
  process of its own that can be killed.
- What comes back is a claim: check it like anything from outside.
- At most 1000 calls and questions and 1000 shown things in one run, 12 options, 150,000 letters in a file.
- It is JavaScript with types that are left out, not all of it: no `enum`, decorators, `#private`, `RegExp(…)`.

[psychoscript](https://github.com/anomalyco/psychoscript) runs the programs. Only `src/code.ts` knows it and none of its
types are in the API, so another interpreter could take its place. Why things are as they are: [docs/design.md](docs/design.md).

## Not there yet

- Trials in the repository, not in the package: [files joined to a graph](docs/graph.md), [questions as A2UI
  surfaces](docs/a2ui.md) and [files as MCP tools](packages/mcp-sandbox/README.md).
- Types for `ask`, `show`, `tools` and `dice` in an editor.
- `needs` in `meta` (which tools a file wants) counts only in mcp-sandbox.
