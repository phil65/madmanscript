# A2UI

> A trial, in the repository only: it isn't in the package on npm. Here it is `src/a2ui.ts`.

JSON Schema says what an answer has to be; [A2UI](https://a2ui.org) (v1.0) is one way to draw it. It is optional:

```ts
import { answerIn, surfaceOf } from '../src/a2ui.js'

const views = new Map() // one for each run

// A show or ask event: messages for any A2UI renderer
const messages = surfaceOf(event, views)

// What the renderer sends back when a button is pressed: action.surfaceId is the id of the question
if (action.name === 'answer') run.answer(action.surfaceId, answerIn(fields, action.context))
if (action.name === 'decline') run.decline(action.surfaceId)
```

For number and integer fields, `answerIn` treats whitespace alone as an empty answer. A required field without a
default then reports a missing answer. Enter `0` to send zero.

Every question gets a form this way, without the program knowing of A2UI. A program can also bring its own surface as
`view`; hosts that can't draw one ignore it. `data` is then what the surface is bound to, and `update` changes only that:

```ts
const bar = show({ done: 0 }, { view: [{ id: 'root', component: 'Slider', max: 100, value: { '@path': '/done' } }] })
bar.update({ done: 40 })
```

The view of an `ask` needs buttons with the events `answer` (its `context` has the values by field) and `decline`.
