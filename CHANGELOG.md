# Changelog

## [Unreleased]

- A2UI leaves a number or integer unanswered when the input contains only whitespace. An explicit `0` still counts.

- Programs can show, return and pass pictures between tools and use `await sheet(pictures, options)`. Hosts get `Pictures`, `planSheet` and a canvas painter in separate entries. The MCP sandbox draws sheets on the server.

## [0.6.1] - 2027-01-02

- `run.save({ stop: true })` saves and ends the run in one step. With `save()` and then `stop()`, a program that computes beside
  its open calls could make one more call in between, and the same one again when it goes on.

## [0.6.0] - 2027-01-02

- `warmup()`, for a process that runs many programs.
- `codeOf(text, { foreign: false }).start(…)` does without the guard for regular expressions, for hosts that can kill the process.
- `codeOf(text, { talk: false }).start(…)` gives a program its tools, but no `ask` or `show`: both names are free for it and for a tool.
- With `clock: true` the program has all that the interpreter has, `Buffer` and its own modules (`require('crypto')`), too.

## [0.5.0] - 2027-01-02

- **Breaking** — `run.save()` now returns `Promise<SavedRun>`. Use `await run.save()`. Runs saved by 0.4 still replay.
- Tools receive `{ id, signal }` as a second argument. Functions taking only the input still work. New saves keep
  the original tool names across changes to the host's tools. A missing tool throws when called.
- `clock: true` lets files use the clock and chance. A waiting run then saves the interpreter's state and resumes
  with just its open events. A long wait can pause the whole run, so timers may fire late. A different interpreter
  build gives the new `CodeError` kind `outdated`. A mismatched clock setting says which one the save needs.
- `codeOf(text, options).start(…)` lets bare programs talk, with replay by default or saved state with `clock: true`.
  It accepts `log` like `file.start`. Plain calls keep their clock.

## [0.4.0] - 2027-01-02

- `log` for `make` and `start`: what the program wrote with `console`.
- `dice.chance(name)` is true half of the time; without a share it was never true.

## [0.3.0] - 2027-01-02

- `trusted` for a faster start of checked texts, `yielding` for helpers that give way to a file's own names, and `during`
  for functions given to one `make`. `prepared` lets the host finish work before a call.
- Files can no longer read or replace the names of a run or use `AbortSignal` and `AbortController` as a clock.
  `lineOf` uses the text already read.

## [0.2.0] - 2027-01-01

- `optionFields`, for `openFile` and `optionsIn`: a host lets options have fields of its own, such as `axis`, each with its check.
- README: how to use `generatorOf`, and that parameters of host functions need a type.

## [0.1.0] - 2027-01-01

- First version: `openFile`, `generatorOf`, `codeOf` and the options, taken from formhouse's `src/sandbox`, with the host
  functions of formmotion's copy.
- `file.start`: programs that `ask`, `show` and call `tools` while they run, as events and answers; `confirm` for going step
  by step, `save` and `saved` for going on later.
- `run.turn()`: all that is open, for hosts that take turns.
- `packages/mcp-sandbox`: files as MCP tools, with the tools and events of other servers, a folder for programs, and
  `find_tools` when there are many. Not published.
- `src/a2ui.ts`: what is asked and shown as A2UI surfaces. Not published.
- `export const input` and `export const gives`: a file says what it takes and gives back, with objects, lists and `kinds` of the
  host, and `make` and `start` hold it to that. `file.input`, `file.gives` and `file.globals`.
- `src/graph.ts`: files joined to a graph that is checked before anything runs, in workers and with a store for results. Not published.
- `file.together`, and `batch` when a graph runs: many small results from one start.
