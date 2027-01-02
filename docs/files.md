# Writing a file

**The ending says what kind of file it is** (`chair.prop.ts`, `night.pattern.ts`): what its function gets, and what it has
to give back. The rest is the same for every kind:

| Export | What it is |
| --- | --- |
| `meta` | what the file is: `about` in one line, and what its kind wants to know. Optional |
| `options` | what can be set, by name, each with a default. Optional, at most 12 |
| `input`, `gives` | what the function gets and what it gives back, by name. Optional, but needed in a graph |
| `default` | one function `(input, dice, set)` that gives back plain data |

## Options

A small part of JSON Schema, always with a `default`; `title` and `description` if you like. Write `as const` behind it.

```ts
export const options = {
  floors: { type: 'integer', minimum: 1, maximum: 4, default: 2 },
  pitch: { type: 'number', minimum: 0, maximum: 60, multipleOf: 5, default: 45 },
  walls: { type: 'string', enum: ['brick', 'plaster'], default: 'brick' },
  door: { type: 'string', format: 'color', default: '#7a4a2a' },
  roof: { type: 'string', anyOf: [{ enum: ['mixed'] }, { format: 'color' }], default: 'mixed' },
  garden: { type: 'boolean', default: true },
} as const
```

## What goes in and out

With `input` the function gets an object with these fields, checked and with the defaults filled in; with `gives` it has to give
back one with those. Fields are written like options, but need no default and may have open ends.

```ts
export const input = {
  plot: { type: 'object', properties: { width: { type: 'number', minimum: 6 }, corner: { type: 'boolean', default: false } } },
  names: { type: 'array', items: { type: 'string' }, optional: true },
} as const
export const gives = { house: { kind: 'house' }, rooms: { type: 'integer' } } as const

export default function house({ plot, names }, dice, set) {
  return { house: …, rooms: 4 }
}
```

- `type`: `string` (`minLength`, `maxLength`, `format`, or `enum`), `number` and `integer` (`minimum`, `maximum`), `boolean`, `object`
  (`properties`), `array` (`items`). `{ kind: 'house' }` is a thing the host knows and checks by itself.
- Everything is needed unless it has a `default` or `optional: true`. `null` counts as missing.
- **The function sees only what it declares**: other fields inside of an input are left out. What it gives back that isn't
  declared is an error.
- In a graph, declare no more than you use: a file runs again only when something changes that it declares.

## Chance

`dice.between(name, from, to)`, `dice.whole(name, from, to)` (both ends included), `dice.pick(name, list)` and
`dice.chance(name, share = 0.5)`. Each decision has a name of its own: the same name is the same number, so one more decision
changes none of the others.

## Talking while it runs

Only for files that do something, and only inside of the function. Where the host doesn't offer it, these names are unknown.

- `const answer = await ask('How long?', { days: { type: 'integer', minimum: 1 } })`: waits; the values by field, or `null`
  when nobody wants to answer. Always handle `null`. Without fields it is a yes (`{}`) or no (`null`).
- `const status = show('Looking …')`, later `status.update('Found 3')`: a text (Markdown) or data. It doesn't wait.
- `await tools.name(input)`: a tool of the host, with one input. It throws when it fails or is declined. Always `await` it.
  A saved run keeps its original tool names. If a tool has since gone away, calling it throws an error you can catch.

Fields are written like options, but may be free texts (`minLength`, `maxLength`, `format: 'date' | 'email' | 'uri'`),
lists of choices (`{ type: 'array', items: { type: 'string', enum: […] } }`), have no default, or be `optional: true`.

By default the program may be run again from its start with the answers it had. So decide only by the input, the options, the dice and
what you were told: then it goes the same way.

## Pictures

Where the host offers pictures, take them from tools. A picture has `width`, `height`, `mimeType` and a string
called `picture` that belongs to this run. Keep the whole object. You can give it to a tool that takes pictures,
pass it to `show`, or return it between texts.

```ts
export default async function () {
  const shots = await tools.camera.views()
  const keep = shots.slice(1, 7)
  const page = await sheet(keep, { title: 'Six views', large: 1 })
  return [page, 'I left out the first and last.']
}
```

`await sheet(pictures, options)` takes 1 to 256 pictures in reading order. It tries different numbers of columns
and rows of equal height with widths that suit each picture. It keeps pictures at their own size or smaller.
If cells would be smaller than 180 by 132 pixels, it splits the list and returns several pictures in a list.
Each then has `first` and `last`, the picture numbers it holds, counting from one. Very narrow pictures can still
be narrow inside a cell. All options are optional.

| Option | What to write |
| --- | --- |
| `columns` | A whole number from 1 to 256 to fix how many go across, up to the number on a page. |
| `labels` | One string per picture, or `false` for none. By default the pictures are numbered from one. |
| `gap` | Space between cells and around the page in pixels, from 0 to 40. The default is 10. |
| `large` | The number of the picture that gets extra room, counting from one. |
| `crop` | `true` fills the cell from the middle as far as the original size allows. By default the whole picture fits. |
| `background` | A colour such as `'#182126'`. The default is `'#f6f5f2'`. The ink follows the background. |
| `title` | One line above each sheet. Long titles and labels end in an ellipsis. |
| `for` | A model from the table below. Leave it out when unsure. |
| `longest` | A smaller limit on either side in pixels, a whole number from 256 to 3000. The model limits still apply. |

The supplied painters draw labels at 17 pixels and titles at 23 on the delivered sheet. They keep each image
below five million bytes after base64 encoding. Use a preset only if the receiving model and detail setting are known.
A client that shrinks images again, or a sheet inside another sheet, can make small writing hard to read.

Limits checked on 2027-01-02. Count partial patches along both sides.

| `for` | Long side in pixels | Budget and source |
| --- | ---: | --- |
| omitted or `'claude-older'` | 1568 | 1568 patches of 28 by 28 for [older Claude](https://platform.claude.com/docs/en/build-with-claude/vision). This is the common frame. |
| `'claude'` | 2576 | 4784 patches of 28 by 28 for [Claude 4.7 and later](https://platform.claude.com/docs/en/build-with-claude/vision). Claude accepts 10 million base64 bytes per image, five million on Bedrock. Above 20 images keep every side within 3000 pixels. |
| `'gpt'` | 2048 | 2500 patches of 32 by 32 for [GPT high detail](https://developers.openai.com/api/docs/guides/images-vision). This uses the smaller side limit shared by most models. |
| `'gpt-original'` | 3000 | Recent [GPT original and auto](https://developers.openai.com/api/docs/guides/images-vision) can keep dimensions up to 65535 but reject more than 30000 patches. We cap the side at 3000 to bound drawing work and fit requests with many images. |
| `'gemini'` | 2304 | [Gemini](https://ai.google.dev/gemini-api/docs/image-understanding) describes tiles of 768 by 768 at 258 tokens each. We chose three tiles each way. The guide gives no pixel ceiling. |

## When the host allows the clock

With `clock: true` you can use `Date`, `Math.random()`, `crypto.randomUUID()`, `crypto.getRandomValues`,
`AbortSignal` and `AbortController`. The interpreter supplies `Math` without rounding and compares texts with its own
`localeCompare`. The named dice still work. The host can save your place while you wait. A time you took before
`await ask(…)` stays the same, and `Date.now()` afterwards includes the time spent waiting.
While a question or tool call is open the whole program may pause, so `AbortSignal.timeout` can fire late.

## Lists and numbers

There is no library: JavaScript itself has most of it, the newer parts too.

```ts
Array.from({ length: n }, (_, i) => i) // 0 to n - 1
list.slice(1).map((b, i) => [list[i], b]) // each with the one before it
names.map((name, i) => [name, sizes[i]]) // two lists side by side
a.flatMap((x) => b.map((y) => [x, y])) // each with each
Object.groupBy(rooms, (room) => room.kind) // { bath: […], hall: […] }
Math.max(low, Math.min(high, value)) // kept between two ends
numbers().filter((n) => n % 2).take(5).toArray() // the first 5 of a generator without an end
```

Also `toSorted`, `toReversed`, `at(-1)`, and `union`, `intersection` and `difference` of a `Set`. Not there: `Iterator.zip`, `Iterator.range`.

## What isn't there

- No `import` and no `require`: all it needs is in the file. `import type` is fine, types are left out.
- No network, files or `setTimeout`. The clock and `Math.random` need the host’s permission.
- No `enum`, decorators or `#private` fields; no `RegExp(…)`: write the expression between slashes.
- Nothing is kept between calls.

`console.log` is allowed and doesn't count.
