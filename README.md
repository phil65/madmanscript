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

Try it in a terminal, in a clone of this repository. `--step` asks before every tool call. Add `--clock` for a file that needs the clock.

```bash
bun install
bun examples/terminal.ts examples/trip.ask.ts --step
```

**Contents:** [The file](#the-file) · [Opening](#opening-a-file) · [Making data](#making-data-make) ·
[Talking](#talking-start) · [Pictures](#pictures) · [MCP](#mcp) · [Errors](#errors) · [Smaller pieces](#smaller-pieces) ·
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
| your `functions` | what the host lets it call | everywhere, or just inside the function with `during` |
| `ask(message, fields?, { view }?)` | waits for an answer; gives the values, or `null` when declined | `start` |
| `show(data, { view }?)` | shows something and goes on; `.update(data)` changes it | `start` |
| `sheet(pictures, options?)` | makes a picture of several pictures | `start` with `pictures` |
| `tools.name(input)` | calls a tool of the host and waits | `start` |

No imports, network or files. By default there is no clock or `Math.random` either.

## Opening a file

```ts
const file = await openFile(text, options)
```

| Option | |
| --- | --- |
| `timeout` | milliseconds of computing for one run |
| `clock?: true` | allow all that the interpreter has: `Date`, `Math.random`, `crypto`, `AbortSignal`, `Buffer` (not in browsers), its own modules. Changes [how a run waits](#waiting-saving-going-on) |
| `most` | bytes of what comes back, and of each thing that is shown, asked or handed to a tool |
| `functions?` | [functions of the host](#functions-of-the-host), also while reading the constants |
| `during?` | names for one `make` only. Give their meanings as `functions` in that call |
| `trusted?` | a [faster start](#a-faster-start) for a text the host vouches for. Off by default |
| `exports?` | names of further constants this kind of file may have; they are in `file.constants`. With `input` or `gives` among them, these are left to you |
| `kinds?` | what `{ kind: 'house' }` in `input` and `gives` means: `{ house: (value) => faults }`, a list of texts, empty when all is well |
| `optionFields?` | further fields an option may have, each with its check: [Your own fields](#your-own-fields-of-an-option) |
| `helpers?`, `refuse?` | functions for one `make` only that know their line; names to refuse, with the reason |
| `yielding?` | those of the `helpers` that give way when a file declares the same name |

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

**Most hosts need only `openFile`.** To check a file's constants yourself, or to put your own words to what is wrong, take
[`generatorOf`](#in-single-steps-generatorof).

### Functions of the host

`Functions` is an object of functions, also in groups, with strings, numbers, booleans and `null` among them.
Arguments come one by one. A function takes and gives back copies of plain data. An async function gives the program a
promise to `await`. A field written as `lazy(() => …)` on an object is worked out each time it is read.

**Give the parameters a type**, best `unknown`. Without one TypeScript takes them for `never`, which fits everywhere, so a
mistake in what you do with them still compiles. What comes is whatever the program wrote.

For a call that needs work done first, `prepared(call, before)` gives a `Prepared` to put in `functions`. The program
waits for `before({ args, signal })` even without `await`. It gets all arguments as one list and a `Signal` that says
when the call is stopped. If it throws, `call` is skipped. Otherwise `call` gets the arguments as usual.

```ts
import { openFile, prepared } from 'madmanscript'

const file = await openFile('export default () => room("hall").width', { ...limits, during: ['room'] })
const room = prepared(
  (id: unknown) => rooms.get(String(id)),
  async ({ args: [id], signal }) => {
    await loadRoom(String(id), signal)
  },
)
await file.make(null, { functions: { room } })
```

Only the names in `during` are taken from that call. Calling one before `export default function` runs is an error.
Keep the functions given at opening repeatable, since the file runs again for each `make` and on replay.

### A faster start

Set `trusted: true` only for exact texts you have checked, such as files you ship. The host decides which ones.
A changed copy needs checking again. **The fast start skips the guard for regular expressions.** Check that none can
take too long, including any made from strings. The file must have no need of the guard or of the replacement for
`localeCompare`, even through a name it puts together itself.

The fast start changes a copy of `Math`, leaving the built-ins for the next run. The same rounding and dice apply.
Files with `clock`, host `functions` or `during` use the ordinary start, as do files with names that could get in the way of
the copy or that use `localeCompare` directly.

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

**Without a clock, the same input, options and seed give the same data**, in a browser as on a server. Takes `set`, `seed` (or `roll`, your
own number for each name), `timeout`, `signal`, `functions` for `during`, `log`, and `more` and `help` for hosts with helpers.

`log` gets the lines the program wrote with `console`, all at once when it is done: `{ log: (lines) => … }`, also for `start`. Of a
program that fails the `CodeError` has them as `logs`.

When the file declares `input` or `gives`, both are checked, and `input` gets its defaults. What doesn't fit is a `CodeError` such as
`its input: plot.width must be a number from 6, got 4`, with the line of the declaration. The same goes for `start`.

With `clock: true`, the interpreter supplies the clock and chance. It also supplies `Math` without rounding and
`String.prototype.localeCompare` as it is. The dice still go by the seed. The regular expression guard stays on.
`together` always gives back `undefined`, so call `make` for each input.

**Many small ones.** A start takes a millisecond or more, often longer than a small program itself. `file.together([{ input, seed }, …],
{ set })` makes a list in one start, each as `make` would, or gives back `undefined` when it can't: one fails, all need more than the
time of one run, or it can't be sure that nothing is left for the next: files with `try`, `async` or promises, or that use or change unusual
built-in things. (A file that hides such a name, as in `Object['is' + 'Frozen']`, can get other results this way.) Then `make` them one by one.

## Talking: `start`

```ts
const run = file.start(input, { set, seed, timeout, tools, confirm, on, log, saved })
```

| Option | |
| --- | --- |
| `tools` | sync or async functions `(input, { id, signal }) => …`, also in groups. A function may take just the input, as in `{ github: { list_issues: async (input) => … } }` |
| `confirm` | `(name, input) => boolean`: which calls wait for a yes. `() => true` is going step by step |
| `on` | gets every event |
| `log` | gets all the console lines once on success, if there are any. A failure carries them in `CodeError.logs` |
| `pictures` | keeps images for [pictures and sheets](#pictures) in this run |
| `saved` | goes on with a saved run |

| On the run | |
| --- | --- |
| `run.result` | a promise of what the file gives back |
| `run.answer(id, value?)` | answers a question, or lets a waiting call go on. Gives back what is wrong; then it stays open |
| `run.decline(id)` | no answer: `ask` gives `null`, a call fails with "… was declined" |
| `run.turn()` | for hosts that take turns: resolves with all open questions once the program only waits, with `[]` when it is over |
| `run.save()` | a `Promise<SavedRun>` of plain JSON. The run stays live, `save({ stop: true })` ends it here in the same step |
| `run.stop()` | ends it |

### Pictures

A tool can give the program a picture. The program can show it, pass it to another tool, put several on a sheet or
return it. Only a small object such as `{ picture: '…', width: 800, height: 600, mimeType: 'image/png' }` enters the
program and counts towards `most`. The host keeps the encoded bytes.

```ts
import { openFile } from 'madmanscript'
import { Pictures } from 'madmanscript/pictures'
import { drawCanvas } from 'madmanscript/canvas'

const file = await openFile(`export default async () => {
  const views = await tools.views()
  return [await sheet(views.slice(1, 7), { title: 'Six views' }), 'I left out the first and last.']
}`, { timeout: 2000, most: 10_000 })

// Each image has bytes, mimeType, width and height.
const pictures = new Pictures(drawCanvas)
const tools = { views: () => images.map(image => pictures.add(image)) }
const [page, sentence] = await file.start(null, { pictures, tools }).result as [unknown, string]
const { bytes, mimeType } = pictures.get(page)
```

- Give each run its own `new Pictures(draw)`. The second argument of a tool also has `pictures`. Call
  `pictures.add({ bytes, mimeType, width, height })` with a `Uint8Array` and the dimensions after rotation.
  Treat the bytes as read only. `pictures.get(handle)` returns those four fields and `sheet`, a boolean.
  `pictures.size` counts bytes. One run holds at most 1,000 pictures and 100 million encoded bytes.
- A handle is an object whose `picture` starts with `picture-` (`isPicture(value)`). Pass it whole, with all its fields
  unchanged. Other data may have a field of that name.
  `pictures.check(value)` checks even nested handles. The run does this for tools, shows and the final result.
  The run calls `pictures.begin` to bind the store to its save. **Keep the same store with the saved run**.
  The save holds a name for the store and the handles. A missing store after the first picture means starting over.
  Both replay and clock saves remember a completed sheet as a call named `<sheet>`. It needs no confirmation.
- `await pictures.sheet(handles, options)` works on the host too. A single page gives a `Picture`. Several give a list
  with `first` and `last` on each handle. See [the options and model limits](docs/files.md#pictures).
- For layout alone, import `planSheet` from `madmanscript/pictures`. Give it a list of `Size` objects
  (`width` and `height`) and optional `SheetOptions`. It returns a list of `SheetPlan` at delivery size.
  Each plan gives `width`, `height`, `background`, `ink`, optional `title` and `cells`. Each `Cell` has the
  original zero-based `index`, the rectangle `source` to take, the destination `x`, `y`, `width`, `height` in
  pixels from the top left and an optional `label`. Title and label are `Caption` rectangles with `text` and
  `font` in pixels.
- A `Draw` function takes `(plan, bytesOf)` and returns a promise of `Encoded` (`{bytes, mimeType}`).
  Read a cell with `bytesOf(cell.index)`. Call `await shorten(text, width, measure)` with a function that measures a
  string in the chosen font, synchronously or asynchronously. Both supplied painters keep PNG up to `smallPng`
  (500,000 bytes), then try JPEG up to `mostBytes` (3,500,000 bytes).
- `drawCanvas` uses a page's canvas, `createImageBitmap` and the browser's sans-serif font. In the repository,
  [the MCP package](packages/mcp-sandbox/README.md#pictures) supplies `draw` for servers. Neither drawing library
  loads with the main entry. Both `madmanscript/pictures` and `madmanscript/canvas` work without the interpreter.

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

Waiting for an answer or a tool has no time limit. To put the run away, save it while it waits and stop it with that:
with `save()` and then `stop()` a program that computes beside its open calls could make one more in between.
Keep the same text, input, settings, seed, host functions and clock setting for the next start. If the clock setting
differs, `start` tells you how the run was saved and which setting to use.

```ts
const run = file.start(input, { tools, on })
const open = await run.turn()
if (open.length) {
  const saved = await run.save({ stop: true })
  // Later, possibly in another process
  const next = file.start(input, { tools, on, saved })
  const waiting = await next.turn()
}
```

- **Without a clock**, the saved run holds the answers in order. The program runs again with them, including after an update.
  Runs saved by 0.4 still work. A fresh start tells all the events again for a new page. In the live run, if the time runs
  out while waiting, it runs again on the next answer without repeating any events or completed tool calls.
- **With a clock**, the saved run holds the interpreter's state. It continues where it left off. Only open questions and
  calls are announced again, with the same ids. The host should keep what was shown if it wants to show it again.
  The interpreter build must match. Save before the run ends. If an ordinary host function blocks a save, the run
  retries until the function finishes or the interpreter's time runs out.
- **In both cases**, a fresh start calls unfinished tools again. The second argument gives each tool its event `id`
  (unique within the run) and a `Signal`. Its `aborted` becomes true on stop, failure or completion. Saving alone
  leaves the signal and work in progress alone. For effects, use the run's identity and the id to recognize a repeated call.

New saves keep the original tool names and groups. The host can add, reorder or remove tools while a run waits.
The program sees its original list and calls the current implementations. Calling a missing tool throws an error the
program can catch. For a 0.4 save, supply the original tools because those saves hold only the answers.

With a clock, a stretch that has had an open question or tool call gets a fresh `timeout` at about 80% of its time.
If anything is still open, the whole program pauses until the next answer or stop. A stretch with no such call runs
up to the interpreter's limit. See [Waiting, both ways](docs/waiting.md).

**Only accept a saved run the host can vouch for.** Anyone who can change it controls what the program does. Keep it
private or protect it against changes, and decide who can use it and how often. The host sets any size limit on this JSON.

## MCP

**[packages/mcp-sandbox](packages/mcp-sandbox/README.md)** serves files as MCP tools, and gives them the tools and events of other
servers. There is no MCP in the core, but the shapes are the same:

- **An MCP server's tools as `tools`:** `{ [name]: (input) => client.callTool({ name, arguments: input }) }`.
- **A question as an MCP elicitation:** `{ message: event.message, requestedSchema: event.schema }`.
- **A file as an MCP tool:** its name, `meta.about` as the description, `file.schema` as the input schema.

## Errors

Messages are written for whoever wrote the file, mostly an agent: what is wrong, and what to write instead.

- **`CodeError`**: the file can't be read or its program failed. `line` is the line in the file as written; `kind` is
  `read` (it never ran), `run`, `endless` (it took too long), or `outdated` (a run saved with a clock, and the interpreter, this package or the host's options changed since: start again without `saved`).
- **`OptionsError`**, a `CodeError`: the options are declared wrong, or `set` doesn't fit. `faults` has all of them.
- **`fail(message)`**: throw it in a function of the host for an error the program can catch and that reads as written.

## Smaller pieces

| Import | What it is |
| --- | --- |
| `generatorOf(text, options)` | reads and runs a file [in single steps](#in-single-steps-generatorof) |
| `codeOf(text, options)` | a bare program without exports and dice, as agents write them for one use. Gives `{ value, logs }` |
| `optionsIn`, `optionFaults`, `valuesOf`, `schemaOf` | check what a file declares (`optionsIn(value, optionFields)`), check and fill in what is set, as a JSON Schema |
| `chance(seed, name)` | the number behind the dice |
| `warmup()` | for a process that runs many programs: await it once at the start. In Bun later programs run slower without it |
| `madmanscript/options` | options and dice alone, without the interpreter: for a page that only shows a form |

```ts
const run = codeOf('return house.rooms.map((room) => twice(room))', { timeout: 1000, most: 10_000 })
await run({ functions: { twice: (n) => n * 2 }, data: { house: { rooms: [1, 2] } } }) // { value: [2, 4], logs: [] }
```

The plain call above always has the interpreter's clock. `codeOf` takes `timeout`, `most`, optional `typescript` to allow
types, `foreign` to guard regular expressions, and `before` (one line) and `after` for code around the text. A plain call
takes `{ functions?, data? }` and optionally `{ timeout?, signal? }`. A cut result has `cut: true`. `run.lineIn(stack)`
finds the first line of the program in a stack.

For a bare program that talks, use `codeOf(text, options).start({ tools, on, confirm, saved, pictures, functions, data, log })`.
All fields are optional. This gives the same `FileRun` and accepts the same `log` callback as `file.start`. Its `result` is the value the program
returns. Here the regular expression guard is on unless you set `foreign: false` (for a process you can kill), and the same rules as for files apply, including replay by
default. Set `clock: true` in `codeOf` to allow the clock in `start`, and `talk: false` if nobody is there to answer: then there is no
`ask` and no `show`, and the program or a tool may have these names.

```ts
const code = codeOf("const t = Date.now(); await ask('Ready?'); return Date.now() - t", { ...limits, clock: true })
const live = code.start()
const [question] = await live.turn()
if (question) live.answer(question.id)
await live.result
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

`generatorOf` takes `timeout`, `most`, `clock`, `trusted`, `functions`, `during`, `helpers`, `yielding` and `refuse` as for `openFile`.
The third argument of `make` takes `settings` (what the function gets as `set`), `more` (its fourth argument), `functions`
for `during`, `help(helper, name, fields, line)`, `log`, `timeout` and `signal`. `file.together` and `file.globals()` are there,
too. Options that a file declares go through `optionsIn` and `valuesOf`.

## Limits

- **Memory isn't bounded**, and a run shares the thread of its host. For programs of strangers on a server, run it in a
  process of its own that can be killed.
- What comes back is a claim: check it like anything from outside.
- At most 1000 calls and questions and 1000 shown things in one run, 12 options, 150,000 letters in a file.
- It is JavaScript with types that are left out, not all of it: no `enum`, decorators, `#private`, `RegExp(…)`.

[psychoscript](https://github.com/anomalyco/psychoscript) runs the programs. Only `src/code.ts` knows it and none of its
types are in the API, so another interpreter could take its place. Why things are as they are: [docs/design.md](docs/design.md).

A pure-Blood (`0.0.30`, `caps: []`) implementation using `psychoscript`'s Blood VM lives under `blood/`; run `blood/tools/check.sh` to check, test, and lint it.

## Not there yet

- Trials in the repository, not in the package: [files joined to a graph](docs/graph.md), [questions as A2UI
  surfaces](docs/a2ui.md) and [files as MCP tools](packages/mcp-sandbox/README.md).
- Types for `ask`, `show`, `tools` and `dice` in an editor.
- `needs` in `meta` (which tools a file wants) counts only in mcp-sandbox.
