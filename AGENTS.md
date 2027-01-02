# AGENTS.md

Programs in one file (`meta`, `options`, one default function), run without any reach. What it is for and what comes
next: `docs/design.md`. The guide for who writes such files: `docs/files.md`.

## Commands

```bash
bun install
bun test
bun run typecheck && bun run lint && bun run fmt
bun run build       # dist/ with types
bun run test:pack   # the packed file in an empty folder
blood/tools/check.sh # Blood 0.0.30 implementation (check, test, lint)
```

## Layout

- `src/code.ts`: runs a text (`codeOf`). **The only file that may import psychoscript**, and nothing of it gets into types.
- `src/regexes.ts`: refuses regular expressions that could take forever; the interpreter can't stop one.
- `src/generator.ts`: a file with exports and dice (`generatorOf`), the same result in every engine.
- `src/options.ts`: what can be set, and the words for what is wrong with it. `src/file.ts`: all of it in one (`openFile`).
- `src/declared.ts`: the entry `madmanscript/options`, which must not load the interpreter (a test holds that).
- `src/run.ts`: a run that talks (`file.start`): events, answers, replay. `src/fields.ts`: what `ask` can ask for, just the
  part of JSON Schema that MCP's elicitation takes. `src/a2ui.ts`: a trial, not in the package; only data, imports only types (`docs/a2ui.md`).
- `src/ports.ts`: what a file takes and gives (`input`, `gives`), on top of the fields of `fields.ts`.
- `src/graph.ts`: a trial, not in the package (`docs/graph.md`), which nothing else loads (a test holds that): opens the files of a graph and checks
  it. `src/plan.ts`: the graph as data. `src/fits.ts`: whether two ports fit. `src/flow.ts`: runs it. `src/jobs.ts`: where programs
  run, here or in workers. `src/store.ts`: results that are kept.
- `packages/mcp-sandbox/`: a package of its own that uses the core as anybody would (`dist/`: run `bun run build` first). All of
  MCP is there, nothing in the core. Its README has its whole API.
- `examples/`: a file that asks, and a front end in a terminal (`bun run example`). `examples/graph/`: a street as a graph
  (`bun examples/graph/run.ts`), the same without one (`by-hand.ts`), and what starts and workers cost (`cost.ts`).
- `blood/`: pure-Blood (`0.0.30`, `caps: []`) port of `madmanscript` backed by `anomalyco/psychoscript`'s Blood VM (`blood/madmanscript/code.blood` is the only file referencing `ps`); verify with `blood/tools/check.sh`.

## Rules

- Bun does everything; no `tsc`, no Node-only scripts. One runtime dependency. No `==` pins.
- Errors are read by agents: say what is wrong **and what to write instead**, with the line.
- It has to run in Node and in a browser, too: nothing of Node or Bun in `src`.
- The README has the whole API of the package: change it with the code.
- User-visible changes get a line under `[Unreleased]` in `CHANGELOG.md`.
