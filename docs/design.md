# Design

## Why

formhouse, formmotion and contexter all run small programs that people and agents write, on
[psychoscript](https://github.com/anomalyco/psychoscript). formmotion had a copy of formhouse's sandbox, which had grown
apart from the original; contexter took it from a package about houses. This is that sandbox by itself (formhouse
`src/sandbox`, 2026-12-30, with the host functions of formmotion's copy).

## Decided

- **One convention**: the ending is the contract, `meta`, `options` and one default function are the same everywhere. It
  is formhouse's, which most kinds of files follow already.
- **The interpreter is a detail.** Only `src/code.ts` knows it and none of its types are in ours (a test and the pack
  check hold that), so that a change of interpreter stays in here. No plug-in system for engines: a second one is written
  when somebody changes.
- **What `meta` must hold is up to the kind** of file, not to this package.

## Tried with

Both in throwaway worktrees, with `src/sandbox` replaced by this package:

- **formmotion**: all 485 tests, every snapshot byte for byte, on psychoscript 0.22 instead of 0.21.
- **formhouse**: the 510 tests of its eight files that lean on programs most (rooms, options, script, style, workshop,
  scenery, film, program), as fast as before where it was timed (`props`: 23 s with either). Not its whole suite. Five
  tests in `entries.test.ts` fail as they should: they list by name what an entry loads, and that is this package now.
  Its agent programs (`agent/program.ts`, `script.ts`, `carpentry.ts`) still build psychoscript's own objects, handed
  through as `data` for the trial; they have to change to plain functions and `lazy`.

## A run as events and answers

The owner's idea (2026-12-30): front ends of any kind that interact with the sandbox, out of the box.

- **JSON Schema is the core, A2UI a view on top.** A schema says what an answer must be, so the host checks it, any form can
  draw it, and an agent can answer as well as a person. The fields are just what MCP's elicitation takes. `src/a2ui.ts`
  turns any question into a form; the rest of the package doesn't know of it.
- **Approvals and steps are one thing**: a tool call that waits for a yes. A step is a call of a tool, not a statement and
  not one of the host's `functions`, which answer at once.
- **Replay instead of snapshots.** psychoscript can save a waiting run as bytes, but only the same build can go on with
  them, and its time limit counts the waiting. Our programs are repeatable anyway, so a run is given up when its time is
  over and runs again with the answers it had. That needs nothing of the interpreter, and what is saved can be read. The
  price: what it computed is computed again.
- Answers are told in the order they came, each after the program had a turn. With several branches at once that is as good
  as the same order; when a program still goes another way, the changed input of a call gives it away.
- **Without anybody in front** the host decides: it declines a question, or answers `{}` for the defaults.

Open: whether a click on something that was only shown should reach the program. Without that, `show` stays simple.

## Files joined to a graph

The owner's idea (2026-12-30): composable sandboxes. **A trial**, built the same day; nothing uses it. What it rests on is that the
same file, input, options and seed give the same: only so may results be kept and programs run in any order.

- **The graph is data and has no words of its own**: no conditions, no loops but `each`, no expressions. What needs thinking is a program.
- **`input` and `gives` are part of a file, not of the graph**, and useful without it: `make` checks them.
- **An input is cut down to what the file declares.** So a file can take a plot with ten fields and declare two, and it runs again
  only when one of the two changes. What a file gives back has to be exactly what it declares, for others count on it.
- **Three answers for an edge.** `yes` is a promise (a test tries it with many ports and values), `maybe` is told in the plan
  and checked while running. A kind fits only the same kind: neither an object into a kind nor the other way around.
- **Everything between nodes is JSON text**: what a worker sends, what a store keeps, what is hashed. So a result is the same
  whether it was made here, elsewhere or last week, and nobody can change it for others.
- **The module of a worker belongs to the host** and calls `serveJobs`. Naming a module for our worker to load would have needed a
  dynamic import, which bundlers don't like.
- **In one thread one program at a time.** Three started together each take three times as long, by the clock that limits them.
- **After one failure the other items of that node aren't started**: a list mostly fails as a whole, and each may take its full time.
- The entries share chunks (`--splitting`), or `CodeError` and `lazy` of one would be strangers to the other. Bun then leaves out the
  `.aot.ts` files, which nothing here needs.

What came out (Ryzen with 16 threads, load 11 to 14, so times are rough and counts exact; `examples/graph`): a street with 24 houses of
some 30 ms each.

| | Time | Processor | Programs run |
| --- | --- | --- | --- |
| One after the other | 1.1 s | 1.5 s | 26 |
| 4 workers, warm | 0.4 s | 1.8 s | 26 |
| 4 workers, their first run | 1.8 to 3.2 s | 10 to 14 s | 26 |
| Again, unchanged | 3 ms | | 0 |
| Another season for the picture | 50 ms | | 1 |
| One house with one floor | 80 ms | | 3 |

- **The store is what counts**, not the workers: it is right for the smallest graph.
- **Handing a job to a warm worker costs next to nothing** (about half a ms, and some 7 ms for each MB there and back).
  Starting one does: 0.2 s, 0.3 s until its first house, and each has to warm up by itself. So it is not the size of a node that decides but
  the work in all: below a second or two, or for a pool that is used once, stay in one thread.

**Against a script by hand** (`by-hand.ts`: `Promise.all`, the same workers, the same store): the same results, the same number of programs
run, times that can't be told apart, and 39 lines instead of 40 of JSON. So the graph makes nothing faster. What it has beyond that: it is
checked before anything runs, all faults at once; it is data that an agent can change and a page can show; a failure names node and item
and leaves the rest; and what isn't wanted isn't run. For a chain that a host has written once, the script is the better one. Worth having
without any graph are `input` and `gives`, the store, the workers, and `together`.

**Many in one start** (`together`, `batch`), from a question of formhouse, where one tower starts 812 small programs of 26 files. 800 tiny
tables, the best of 4, load 13:

| Items a start | Starts | Here | In a worker |
| --- | --- | --- | --- |
| 1 | 800 | 2.6 s | 2.9 s |
| 10 | 80 | 1.0 s | 1.2 s |
| 100 | 8 | 0.19 s | 0.20 s |
| 800 | 1 | 0.11 s | 0.12 s |

- **It is only a try.** The file stands in a function, so what it declares is new for each item; the built-in things and the host's functions are frozen (some 10 ms
  a start, so it pays from about five items on); each item has dice, options and input of its own. If anything fails, all run singly, and
  that says item and line. So no error had to be told in a new way, and a wrong guess costs the time limit of one run at most.
- **What isn't clearly harmless runs singly, by its text** (`HARMLESS` and `NOTICING` in `src/generator.ts`): files that use other built-in
  things, such as `URL`; that have `try`, for they could catch what the freezing throws, or ask whether something is frozen; and that have
  `async`, `await` or promises, for those could go on when it is the turn of the next. The same goes for files with `helpers`, and with an
  `import type` that isn't at the top. In a review Codex got wrong results out of the
  first version by `try`, `isFrozen`, a promise, and a field put on a function of the host.
- What is left: a file that puts such a name together while it runs (`Object['is' + 'Frozen']`) can still notice. It spoils only its
  own results, but a store keeps them.
- **For the houses it is worth nothing**: 24 starts of 30 ms each become 4, and fewer things run side by side. So it is an option and not
  the rule.
- **Why a start is that slow: our own preparations.** An empty program takes 0.05 ms, with a single built-in thing changed 1 to 2 ms, for
  the interpreter hands its built-in things to the next run only when nobody touched them. We change some in every run (`STEADY`, and the
  guard for regular expressions). Doing that without touching them would help every program, not only those in lists.

Open: the hash can't see the host's functions (`version` is the host's word for it); a file that never rolls is run again for another
seed all the same; a graph can't be a node of another one.

## Next

On npm and public since 2027-01-01 (0.1.0): the core and `madmanscript/options`. The owner wants a small, focused API of their own over
psychoscript, used by all their libraries. Graphs, A2UI and `packages/mcp-sandbox` stay trials in the repository.

1. **The file format on one page**, with examples that agentpool-rs (Rust, its own reader) tests against, too. contexter's scripts adapt to
   it: today they have `@title` comments, `min`/`max` and `tools` as a parameter.
2. **formmotion** uses the package since 2027-01-01 (about 500 lines of source less, no wrapper). **formhouse** is being switched
   so that only madmanscript knows the interpreter. It keeps the list of texts it trusts and checks `axis` with `optionFields`.
   Its agent programs get functions, `lazy` and `prepared`. A house program names its functions in `during` and gets them on `make`.
3. **contexter**: CAD scripts first, for they never wait and always give the same; then `.script.ts`. From there come reading `input`
   without running the file, and changing a default in the source. Its tools, credits, approvals, tasks and killable processes stay there.
4. **Waiting, both ways.** contexter saves the interpreter's state: small, but only the same psychoscript goes on with it. We run again with
   the answers: that outlives an update, but keeps every answer, and allows no clock. The core should offer both; a clock could be
   recorded like an answer.
5. psychoscript 0.23: nothing in it for us (run ids for namespaces and sessions; a saved run that misses a durable function fails and no
   longer hangs).
6. Host-bound capabilities for secrets (`needs` / connections without exposing keys to programs): [docs/secrets.md](secrets.md).

## A file as a small process in MCP

**Built as a trial the same day** (`packages/mcp-sandbox`). What came out:

- MCP (since 2026-07-28) asks in the middle of a call just as our runs go on: the server ends the call with its questions and
  a state, the client answers and calls again, and the tool runs from its start. Our saved run can be that state, and then the
  server remembers nothing. But it holds all that the tools gave, so by default it stays in the server and the state is a
  name for it: this is mostly a local process (the owner's question, 2026-12-30). Replay was the right choice for this without anybody having planned it.
- The fields of `ask` go into an elicitation as they are.
- Events are a tool (`tools.ci.next_event`) and not a word of their own: the core didn't have to change. The event is in the
  saved run, with its cursor.
- Not solved: tasks that survive a restart, and what starts a file by itself. Both need a place to keep runs.

The thoughts before that:

From talking with the owner (2026-12-30), who is not sure that this is worth a library; full MCP integration may be what
makes it so.

A run is close to an MCP task already: it takes a while, stops for input, and can go on later.

| In a program | In MCP |
| --- | --- |
| a running file | a task, `working` |
| `ask` | the task is `input_required`; the question is an elicitation with the same schema |
| `show` with a text | the task's status message, or progress |
| a saved run | a task that survives a restart of its server |
| `await event(name, filter)`, not there yet | an event of an MCP server (extension `io.modelcontextprotocol/events`) |

The last one makes a file more than a tool that is called: **a small process that waits for something, looks at it, asks a
person when unsure, and acts.** No model runs while it waits. As an example: when a CI run fails, fetch the log, let a cheap
model sort it into flaky or real, and ask only about the real ones.

What is there to build on: `poll_events` of githarbor-rs (pull requests, CI runs), `mcp-webhooks`, contexter's tasks (an MCP
event starts a script, `on: { mcp: … }`), and the scripts of agentpool-rs (`event` and `ask`, but only for agents). None of
them is one file that any MCP client could start.

Where it gets hard:

- **Runs of weeks.** Replay gets slower with every answer, and a changed file can't go on with an old run. The way around:
  one event starts one short run. Then a file rather says in its `meta` what starts it, and `event` inside is for the few
  that wait for a second thing.
- **Events missed while nobody listens.** They come with cursors: the cursor would belong into the saved run.
- **Who answers** when no client is connected: the task stays `input_required`, but somebody has to be told.

How to find out: serve a folder of files as MCP tools, as tasks where they take long, and use two or three real ones for a
week. If nobody reaches for them, it was a nice idea.

The table is from the types of MCP's draft (`DRAFT-2026-v1`) and our own event servers, not from a running trial. Look at the
current spec first.
