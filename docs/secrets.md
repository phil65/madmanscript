# Secrets and host-bound capabilities

**Status:** idea (2026-12-31). Nothing built.

## The problem

A program written by an agent often needs to call an authenticated API — for example, a script that fetches OpenRouter credits and daily activity for a dashboard — without giving the agent or the script direct access to the API key or OAuth token.

Handing a raw secret string into the sandbox (`secrets.OPENROUTER_KEY`) breaks immediately: the script can `return` it, log it, write it to a file, or send it to another endpoint. Even placeholder substitution (`Bearer __SECRET__`) fails if the script controls the target URL.

## Core idea: named capabilities, not secret values

Because madmanscript programs have **zero ambient authority** (no raw `fetch`, no sockets, no environment variables — every external effect goes through host-provided `tools`), secret values never need to enter the interpreter at all.

Instead, the host stores **domain-bound connections** (name, `baseUrl`, allowed HTTP methods/paths, sealed credentials) and exposes only scoped tool handles to the program:

```ts
export const meta = {
  about: 'Fetches OpenRouter credits and daily activity',
  needs: {
    connections: [{ name: 'openrouter', methods: ['GET'] }],
  },
} as const

export default async function usage(input, dice, set) {
  const credits = await tools.http({ connection: 'openrouter', path: '/credits' })
  const activity = await tools.http({ connection: 'openrouter', path: '/activity' })
  return { credits: credits.data, activity: activity.data }
}
```

The secret never enters the interpreter heap, `console.log`, `run.save()` replay state, or the authoring agent's context.

## What belongs in madmanscript (stay small and host-agnostic)

The core library stays browser-safe with no crypto, HTTP, or credential storage:

1. **Static `needs` declarations** (extending `needs` in `meta`, which today only `packages/mcp-sandbox` reads): `openFile()` exposes what tools and connections a file requires before a single line runs, so any host can inspect permissions, show a connect/approval prompt, and bind only the requested capabilities into `tools`.
2. **Never collect secrets via `ask()`:** `ask()` hands answers directly to the program and persists them in `run.save()` as plain JSON. Missing credentials must be gathered out-of-band by the host (prompted from `needs` or a host connect action), with the program seeing only that the connection is ready.
3. **Approval and pinning via `confirm(name, input)`:** Hosts can require confirmation on the first run of a file (or whenever the file hash changes) and on any non-`GET` call, using the existing `confirm` hook.
4. **Sensitive tool outputs in `run.save()` (optional):** For Level 2 privacy (hiding returned account data as well as the credential), a host may want certain tool outputs excluded from persisted replay logs or marked ephemeral.

## What belongs in the host

The security boundary lives in the host function behind `tools.http` / `tools.connect`:

- **Fixed `baseUrl` + relative `path`:** Resolve `new URL(path, conn.baseUrl)`, reject path traversal (`..`) and protocol-relative URLs (`//evil.com`), and assert `resolved.origin === base.origin && resolved.pathname.startsWith(base.pathname)`.
- **Read-only by default:** Default connections to `GET`/`HEAD` (plus optional path allowlists) to prevent confused-deputy abuse on the allowed host (e.g. a prompt-injected script calling `POST /api/v1/keys` to mint a new key, or `POST /api/v1/chat/completions` to spend credits).
- **No credential-forwarding redirects:** Use `redirect: 'manual'` or strip auth headers on any redirect so an open redirect on the target host cannot bounce credentials elsewhere.
- **Response and error scrubbing:** Redact exact matches of the raw secret (and URL-encoded / base64 variants) from upstream responses, headers, and error messages before returning data into the sandbox.
- **Two visibility levels for authoring agents:**
  - *Level 1 (hide credential, show response):* Agent runs the script against the bound connection to inspect the JSON shape and build views/transforms; the key itself is unreachable.
  - *Level 2 (hide credential and live data):* When invoked by an agent, the host executes the call and returns only a structural schema / type-redacted sample; real values flow only when a human triggers the run.

## Open questions

1. Should `needs` live inside `meta` (plain unchecked data today) or become a checked top-level export alongside `options`, `input`, and `gives`?
2. Should `run.save()` stay strictly ignorant of data sensitivity (leaving ephemeral/redacted runs to the host), or support a per-call flag to omit payloads from saved JSON?
3. How should `packages/mcp-sandbox` handle `needs.connections` — via a small local connections config file, or only MCP tools?
