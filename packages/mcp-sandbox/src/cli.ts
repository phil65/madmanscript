#!/usr/bin/env bun
/**
 * `mcp-sandbox <folder> [--config mcp.json] [--files data] [--write] [--programs] [--yes]`: serves the
 * programs of a folder over stdio.
 *
 * The config is the usual one: `{ "mcpServers": { "github": { "command": "…", "args": […] }, "mail": { "url": "…" } } }`.
 * `--files` is a folder that programs can read and write in; each write asks, except with `--write`.
 * `--yes` lets programs call every tool without asking.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { EventsClientExtension } from '@modelcontextprotocol/client/ext/events'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { folderTools } from './folder.js'
import { openSandbox } from './sandbox.js'

interface ServerConfig {
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: 'string' },
    files: { type: 'string' },
    write: { type: 'boolean' },
    programs: { type: 'boolean' },
    yes: { type: 'boolean' },
  },
})

async function connect({ command, args = [], env, url, headers }: ServerConfig) {
  const events = new EventsClientExtension()
  const client = new Client(
    { name: 'mcp-sandbox', version: '0.0.0' },
    { versionNegotiation: { mode: 'auto' }, extensions: [events] },
  )
  const given = { ...(process.env as Record<string, string>), ...env }
  await client.connect(
    url
      ? new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
      : new StdioClientTransport({ command: command!, args, env: given }),
  )
  return { client, events }
}

const [folder] = positionals
const names = folder ? readdirSync(folder).filter((name) => /\.(ts|js)$/.test(name)) : []
const files = Object.fromEntries(
  await Promise.all(names.map(async (name) => [name, await Bun.file(join(folder!, name)).text()] as const)),
)
const config = values.config
  ? ((await Bun.file(values.config).json()) as { mcpServers?: Record<string, ServerConfig> })
  : {}
const clients = Object.fromEntries(
  await Promise.all(
    Object.entries(config.mcpServers ?? {}).map(async ([name, one]) => [name, await connect(one)] as const),
  ),
)
const sandbox = await openSandbox({
  files,
  clients,
  ...(values.files && { own: [await folderTools(values.files, { write: values.write ? 'free' : 'ask' })] }),
  programs: values.programs,
  ...(values.yes && { confirm: () => false }),
})
// Only stderr: stdout is the connection.
for (const { file, message } of sandbox.problems) console.error(`${file} is no tool: ${message}`)
console.error(`mcp-sandbox: ${sandbox.tools.map(({ name }) => name).join(', ') || 'no files'}`)
serveStdio(() => sandbox.server(), {
  onclose: () => {
    for (const { client } of Object.values(clients)) void client.close()
  },
} as never)
