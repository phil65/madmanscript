# Waiting, both ways

**Built in madmanscript, 2027-01-02.** The change to contexter is still ahead.

## Why two ways

By default a run can **run again** from the start with all the answers it has. The answers are small and outlive
interpreter updates. Without a clock the program has only its dice for chance.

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

## The host doesn't choose, the clock decides

```ts
const file = await openFile(text, { ...limits, clock: true })
const run = file.start(input, { tools, on })
await run.turn() // for a file that asks a question
const saved = await run.save({ stop: true }) // without it the live run continues

file.start(input, { tools, on, saved }) // another process, another day
```

| | without `clock` | `clock: true` |
| --- | --- | --- |
| In the file | no `Date`, `Math.random`, `crypto` | all three |
| `save()` holds | the answers so far | the state of the interpreter |
| Goes on after an update of madmanscript | yes | only if neither the interpreter nor our code around the program changed, else a `CodeError` of the new kind `outdated` |
| Events when it goes on | all again, for a new page | only open questions and calls |
| `make`, `together` | both as before | `make` can vary, `together` gives `undefined` |

One new option. All else stays: `ask`, `show`, `tools`, `answer`, `turn`.

## What changed for both

1. **`save()` gives a promise.** Callers of 0.4 have to await it. Their saved runs still work without a clock.
2. **Tools get a second argument `{ id, signal }`** with the same `id` when a call is made again after saving, and a sign that the run is over.
   contexter's "later" is then a tool that doesn't answer until the run is saved, with no word of its own for it.
3. **Bare programs can talk** with `codeOf(text, options).start({ tools, on, confirm, saved, functions, data, log })`.
   As for files, `log` gets any console lines once on success. A plain call of `codeOf` keeps its clock as before.
4. **The tool list can change.** New saves keep the original names in order, including groups. The wrapper is built
   from that list and calls the functions available now. New names stay out of an old program. If a tool is gone,
   the program can catch the error when it calls it. Saves from 0.4 use the list supplied at restart.

## What came out differently

- The trial used calls marked idempotent. Here a durable call gives each question or tool its number once. When the
  interpreter continues, the same process waits on the original promise. A new process asks or calls again. An answer
  already given while the interpreter was stopping goes in the save until the interpreter has received it.
- The random suffix for the host names, the counts of calls and shown things, and whether the file's function has
  begun travel with the state. The text and options that affect the generated program must match. A different
  interpreter build gives `outdated`. A different clock setting gives a message telling which setting to use.
  A clock run has to be saved before it ends.

## What counts as waiting

psychoscript 0.22 charges wall time, including open calls, and carries the time across resumes. For a clock run
we check once at 80% of each stretch's `timeout`, or when the first question or tool call comes if it comes later.
A stretch without either runs up to the interpreter's own limit and an endless loop fails with `endless`.

If anything has been open, we suspend and reset the time used to zero. If all answers are in, the run goes on
at once. Otherwise the whole run waits for the next answer or stop, including branches that were computing.
An `AbortSignal.timeout` may therefore fire late. An explicit `save()` during a running stretch resumes the live
run immediately. While the run is put away, `save()` can use the state already held. If an ordinary host function
is blocking suspension, we retry while the interpreter's time allows.

## Through the package

Bun 1.5.0 with psychoscript 0.22.0, medians of five warm runs. A file added up lengths of 5,000-character replies
and asked one question. Save starts at the question event and includes base64 and resuming the live run.
Going on starts at `file.start` on the already open file and includes answering and getting the result. No tool ran again.

| Earlier calls | Interpreter bytes | Saved JSON bytes | Save | Go on |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 18,642 | 24,991 | 8.1 ms | 11.4 ms |
| 100 | 23,738 | 31,789 | 8.5 ms | 11.4 ms |

These states include the guard and file wrappers. A file that keeps the replies in its own variables saves those too.

For 100 calls in sequence with a 3,000 ms timeout, the median of three warm runs was as follows.
All finished within one stretch, with no automatic suspension.

| Delay per call | Without a clock | With a clock |
| ---: | ---: | ---: |
| 0 ms | 30 ms | 19 ms |
| 2 ms | 240 ms | 234 ms |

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
