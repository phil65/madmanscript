# Waiting, both ways

**Status:** proposal (2027-01-02). Nothing built. It is what contexter needs before its scripts can use this package.

## Today

A run that waits for an answer is given up and **runs again** from the start with all the answers it has. That is small, outlives every
update, and works because a file gives the same for the same: no clock, no chance but the dice.

contexter's scripts may use the clock, wait for a person for up to a day, and call many tools before that. It saves the **state** of the
interpreter instead and goes on from there.

## What a trial showed

psychoscript 0.22, a program with names of our kind, one run each on a busy machine:

| Before the question | State | The answers, for running again | Save | Go on |
| --- | --- | --- | --- | --- |
| nothing | 8 kB | 0 kB | 26 ms (the first) | 38 ms (the first) |
| 100 calls of 5 kB, only added up | 13 kB | 494 kB | 7 ms | 10 ms |

- Going on makes no earlier call again, only the one that is open, by the same number. The clock goes on, too: `Date.now()` from before
  and after can be compared.
- The names we put in the program have to be the same when it goes on. They are made by chance for each run now, so they are saved along.
- A state only works with the same build of the interpreter. Otherwise it is refused when it is read.

## Proposal: the host doesn't choose, the clock decides

```ts
const file = await openFile(text, { ...limits, clock: true })
const run = file.start(input, { tools, on })
const saved = await run.save() // plain JSON, as today

file.start(input, { tools, on, saved }) // another process, another day
```

| | without `clock` (as today) | `clock: true` |
| --- | --- | --- |
| In the file | no `Date`, `Math.random`, `crypto` | all three |
| `save()` holds | the answers so far | the state of the interpreter |
| Goes on after an update of madmanscript | yes | only with the same interpreter, else a `CodeError` of the new kind `outdated` |
| Events when it goes on | all again, for a new page | only the open questions |
| `make`, `together` | as today | `make` only, and not the same each time |

One new option. All else stays: `ask`, `show`, `tools`, `answer`, `turn`.

**Also needed, for both:**

1. **`save()` gives a promise.** Saving a state takes a moment. This breaks 0.3; only the trials here use it.
2. **Tools get a second argument `{ id, signal }`**: the same `id` when a call is made again after saving, and a sign that the run is over.
   contexter's "later" is then a tool that doesn't answer until the run is saved, with no word of its own for it.
3. **Bare programs can talk, too:** `codeOf(text, options).start({ tools, on, saved })`. contexter's `run_code` is a few lines without
   exports, and waits as well.

## What stays with the host

- Who can change a saved state decides what the program does. contexter signs it, for one owner, one day and one use. This package only says so.
- Processes that can be killed, limits for memory and computing time, credits, approvals.

## Left out

- **Recording the clock like an answer** and running again: nothing new to save, but it keeps all the answers (494 kB above, contexter allows
  1 MB), computes all of it again, and every look at the clock has to be recorded.
- **Saving both** to outlive an update with a clock: needs the same recording.
- **An option for the way of waiting:** a host would have to know which one fits, and only one does.

## Then, in contexter

1. CAD scripts: `make`, nothing of this is needed.
2. `sandbox-worker.mjs` calls `start` in the place of psychoscript. Process, limits and signing stay. Scripts that wait in that moment are
   `outdated` once.
