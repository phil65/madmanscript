# mcp-sandbox

**One-file programs as MCP tools.** Put a [madmanscript](../../README.md) file in a folder, and every agent has it as a
tool. Inside, the program can call the tools of other MCP servers, ask the user, and wait for events. It reaches nothing
else.

```
agent ──MCP──▶ mcp-sandbox: your files as tools ──MCP──▶ github, mail, …
      ◀─ ask ─
```

> A trial, like all of this repo. Tested against the SDK's own clients and servers, and tried once with Claude Code and
> repodeck behind it (`run_program`: 93 repos counted and sorted in two small programs, a few lines in the agent's context).
> Questions, tasks and events haven't met a real agent yet.

## Use it

```bash
bun packages/mcp-sandbox/src/cli.ts <folder> --config mcp.json --programs
```

As a server in an agent's config:

```json
{ "mcpServers": { "sandbox": { "command": "bun", "args": ["…/packages/mcp-sandbox/src/cli.ts", "…/my-tools", "--config", "…/mcp.json"] } } }
```

| | |
| --- | --- |
| `<folder>` | each `.ts` / `.js` file in it is a tool: `clean.tool.ts` is `clean` |
| `--config` | the servers whose tools programs may call, in the usual form (`mcpServers` with `command`, `args`, `env`, or `url`, `headers`) |
| `--files` | a folder for programs: `tools.files.read`, `list` and `write`. Replacing a file asks, except with `--write` |
| `--programs` | offers `run_program`, too: the agent writes a program and has it run at once |
| `--yes` | no tool asks, except those named in `ask` ([below](#what-needs-a-yes)) |

## A file

```ts
// clean.tool.ts
export const meta = { about: 'Closes old issues of a repo', needs: ['github.list_issues', 'github.close_issue'] } as const

export const input = { repo: { type: 'string', description: 'owner/name' } } as const

export const options = { most: { type: 'integer', minimum: 1, maximum: 50, default: 10 } } as const

export default async function clean({ repo }, dice, set) {
  const issues = await tools.github.list_issues({ repo })
  const go = await ask(`Close ${issues.length} issues?`)
  if (!go) return 'Nothing was closed.'
  for (const { number } of issues.slice(0, set.most)) {
    show(`Closing #${number}`)
    await tools.github.close_issue({ repo, number })
  }
  return 'Done.'
}
```

| In the file | In MCP |
| --- | --- |
| the file's name, `meta.about`, `meta.title` | the tool's name, description and title |
| `input` and `options` together | its input schema. `input` is written like the fields of `ask`, and is what the function gets first |
| `meta.needs` | nothing, but without these tools the file is left out, with the reason |
| `meta.readOnly` | the hint that it changes nothing |
| `meta.long` | it becomes a **task** where the client knows tasks |
| `ask` | a question to the user (elicitation), with a form |
| `show` | progress, or the status of a task |
| `tools.github.…` | a tool of another server. Gives its data; throws when it fails |
| `await tools.ci.next_event({ name, arguments?, after? })` | the next event of a server that has these. `after`: the event before, to miss none |
| `tools.files.read({ path, from?, lines? })`, `list({ path?, deep? })`, `write({ path, text, replace? })` | the folder of `--files`, and nothing outside of it, also not by a link |

## What needs a yes

| A tool that | |
| --- | --- |
| only reads (`readOnlyHint`) | runs |
| only adds something (`destructiveHint: false`) | runs |
| may destroy something, or doesn't say | asks the user first |
| is named in `ask` | asks the user first, whatever it says, also with `--yes` |

**Only adding isn't always harmless**: a mail that is sent can't be taken back. And a tool says all this of itself. So name what
you want to see first, beside its server in the config:

```json
{ "mcpServers": { "mail": { "command": "mail-mcp", "ask": ["send_*", "reply"] } } }
```

A name there that no tool has is an error at the start, so that a typing mistake doesn't go unseen. The question has a box
**"Yes to all calls of … in this run"**. In the folder a new file is written at once, and replacing one asks. The agent
sees which tools ask.

## In code

It takes connected clients and wires them up:

```ts
import { byLabel, folderTools, openSandbox } from 'mcp-sandbox'
import { serveStdio } from '@modelcontextprotocol/server/stdio'

const sandbox = await openSandbox({
  files: { 'clean.tool.ts': text },
  clients: { github: client, mail: { client: other, events, ask: ['send_*'] } }, // events: an EventsClientExtension
  own: [await folderTools('./data', { write: 'free' })], // or 'ask' (the default), 'never'
  programs: true,
  confirm: byLabel, // the default; or (tool, input, name) => boolean
})
sandbox.problems // files that are no tools, and why
serveStdio(() => sandbox.server()) // or createMcpHandler(() => sandbox.server())
```

`upstreamsOf(clients)` gives only the `tools` for `file.start(…)`, for a host that isn't an MCP server itself.

## What the agent sees

Never the tools of the other servers one by one: they are only there inside of programs. Its list stays this short:

- **one tool for each file** in the folder,
- **`run_program`**, whose description says how to call every tool,
- **`find_tools`**, only when there are too many for that (more than 20,000 letters): it gives the schemas by words.

Results stay in the sandbox, and only what the program returns gets into the agent's context. What the next program needs can
wait in the folder.

## How a question works

MCP asks in the middle of a call by ending it: the server gives back its questions and a state, the client answers and
calls again. A madmanscript run goes on just like that, from the start with all it was told before, so no tool is called
twice. Clients from before 2026 are asked the old way, by the SDK.

What it was told, such as everything the tools gave back, has to be somewhere in between (`state`):

| | `here` (the default) | `client` |
| --- | --- | --- |
| Where | in the memory of the server; the client gets a name for it | with the question, signed |
| How much | 200 million letters for all runs together | 500,000 letters for one |
| The server ends before the answer | the question is lost | it goes on, also on another server with the same `key` |
| The client can read what the tools gave | no | yes |

An answer counts once, and for a day.

## Not there yet

- Tasks and open questions live in memory: they are gone when the server ends. Their runs could be saved in a file, but
  nobody does it.
- Waiting for an event keeps a call open. Without `meta.long` the client's time limit ends it.
- When a server asks something itself while a program calls it, nobody hears it.
- Many clients give up after 10 rounds of questions in one call (the default of MCP's SDK). Each question is one, unless some
  wait together (`Promise.all`); the box "yes to all" makes many of them one.
- A file is read once, at the start.
