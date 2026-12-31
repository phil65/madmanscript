# Changelog

## [Unreleased]

- First version: `openFile`, `generatorOf`, `codeOf` and the options, taken from formhouse's `src/sandbox`, with the host
  functions of formmotion's copy.
- `file.start`: programs that `ask`, `show` and call `tools` while they run, as events and answers; `confirm` for going step
  by step, `save` and `saved` for going on later.
- `run.turn()`: all that is open, for hosts that take turns.
- `packages/mcp-sandbox`: files as MCP tools, with the tools and events of other servers, a folder for programs, and
  `find_tools` when there are many. Not published.
- `madmanscript/a2ui`: what is asked and shown as A2UI surfaces.
- `export const input` and `export const gives`: a file says what it takes and gives back, with objects, lists and `kinds` of the
  host, and `make` and `start` hold it to that. `file.input`, `file.gives` and `file.globals`.
- `madmanscript/graph`: files joined to a graph that is checked before anything runs, in workers and with a store for results.
- `file.together`, and `batch` when a graph runs: many small results from one start.
- `packages/decide`: browser-safe, zero-dependency semantic combinators over decision models (`filter`, `findBest`, `rank`,
  `route`, `tournament`, `improve`, and low-level primitives). Not published.
