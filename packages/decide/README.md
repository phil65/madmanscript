# decide

**Semantic combinators over decision models.** Filter, rank, route, compare and repair items with plain-English criteria
and calibrated probabilities — zero runtime dependencies, browser-safe, and no network code inside the library.

> A trial, like all of this repo: private, not on npm, and the API may change.

## Why explicit combinators (not hidden prompt magic)

Decision models (`~typesafe/jev-latest`, `liquid/d1.2`) answer typed questions in one forward pass with calibrated
probabilities instead of prose. Rather than guessing intent from variable names or hiding prompts behind proxies, every
combinator here takes **explicit plain-English statements or option descriptions**, and bakes in the guardrails real
decision models need:

- **Jitter smoothing (`samples`):** real decision models have ~0.04 stochastic variance on the exact same input. Pass
  `samples: 3` (the default in `improve`) to average parallel calls, and use noise-aware thresholds (`minDrop: 0.08`) so
  noise never masquerades as signal.
- **Order-bias cancellation (`tournament`):** comparing A vs B asks both `(A, B)` and `(B, A)` by default (`swap: true`)
  and averages the probabilities so first-option bias cancels out.
- **Cheap-first funneling (`findBest` / `rank`):** deterministic JS `must` predicates drop broken candidates at zero
  cost before `represent` or `decide` ever runs; optional `screen` evaluates cheap text before expensive image renders;
  `diverse` picks distinct top-K survivors via greedy MMR instead of near-clones.
- **Refusal and malformed-distribution safety:** refusals, missing keys, negative/NaN probabilities, or distributions
  whose mass is not near 1 are **never** silently treated as `0.0`. They surface as `missing: true` (or are transparently
  re-asked when `retries > 0`).
- **Bounded concurrency and cancellation:** every batch respects `parallel` (default `8`) and `AbortSignal`.

## Plugging in a transport (`Decide`)

You supply any `(request, { signal }) => Promise<DecisionResponse>` function:

```ts
// With acp-web's client:
import { decider } from 'decide'

const d = decider((req, opts) => client.decide(req, opts))
```

```ts
// Directly against OpenRouter's POST /decisions:
import type { Decide } from 'decide'

const openrouter: Decide = async (request, opts) => {
  const res = await fetch('https://openrouter.ai/api/v1/decisions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
    },
    body: JSON.stringify({ model: '~typesafe/jev-latest', ...request }),
    signal: opts?.signal,
  })
  if (!res.ok) throw new Error(`Decisions API ${res.status}: ${await res.text()}`)
  return res.json()
}
```

## Example

```ts
import { assetOf, decider } from 'decide'

const d = decider(openrouter, { parallel: 8 })

// 1. Filter a batch with explicit statements (batched in one request per item)
const { kept } = await d.filter(tickets, ['The writer is asking for a refund.', 'The message is in English.'], {
  min: 0.7,
  represent: (t) => `${t.subject}\n\n${t.body}`,
})

// 2. Funnel & pick 3 distinct top candidates (cheap JS must -> batched criteria -> MMR diversity)
const { ranked } = await d.findBest(candidates, {
  must: [(c) => c.price <= 200, (c) => c.inStock],
  criteria: [
    { name: 'readable', statement: 'All labels are legible with no overlap.', must: 0.7, weight: 2 },
    { name: 'balanced', statement: 'The layout looks balanced and well-spaced.', weight: 1 },
  ],
  top: 3,
  diverse: (a, b) => Math.abs(a.styleScore - b.styleScore),
  represent: (c) => ({ state: c.caption, assets: { preview: assetOf(c.pngDataUrl) } }),
})

// 3. Break close ties with order-bias-cancelled pairwise tournament
const { winner, margin } = await d.tournament(
  ranked.map((r) => r.item),
  'Which option is clearer and easier to scan at a glance?',
)

// 4. Route an item into an explicit handler
const routed = await d.route(ticket, {
  refund: { description: 'Customer requests a refund or chargeback', handle: (t) => queueRefund(t) },
  bug: { description: 'Customer reports broken software behavior', handle: (t) => fileBug(t) },
}, { minConfidence: 0.7, other: (t) => sendToHuman(t) })

// 5. Noise-aware local repair loop (defaults: samples = 3, minDrop = 0.08)
const repaired = await d.improve(draft, {
  diagnose: {
    overlap: 'Two text labels overlap or collide.',
    clipped: 'An element is cut off at the edge.',
  },
  mutate: (cur, { worst }) => fixDefect(cur, worst.name),
  check: (cand) => cand.width > 0 && cand.height > 0,
  maxSteps: 5,
})
```

Try the runnable offline/live example:

```bash
bun packages/decide/examples/triage-and-rank.ts
OPENROUTER_API_KEY=... bun packages/decide/examples/triage-and-rank.ts --live
```

## API

### Combinators

| Function | What it does | Returns |
| --- | --- | --- |
| `filter(items, criteria, opts)` | Keeps items passing one or more statements (`min`, `samples`, `parallel`, `represent`, `signal`) | `{ kept, dropped, results, calls }` |
| `findBest(items, opts)` | Cheap `must` predicates → optional `screen` → batched `criteria` (`weight`, `must`) → top-K (`top` default `1`) with optional `diverse` MMR selection | `{ best, ranked, dropped, calls }` |
| `rank(items, opts)` | Same funnel as `findBest` with `top` defaulting to all survivors | `{ best, ranked, dropped, calls }` |
| `route(item, cases, opts)` | Semantic `switch` over `{ [label]: description \| { description, handle } }` with `minConfidence` and `other` fallback | `{ choice, topChoice, matched, fallback, missing, probability, probabilities, variance, result, samples, calls }` |
| `tournament(items, prompt, opts)` | Pairwise A/B round-robin with both-ways `(A, B)` + `(B, A)` averaging (`swap: true` default) | `{ winner, ranked, matrix, pairs, margin, missingPairs, calls }` |
| `improve(initial, opts)` | Critique-guided local repair loop (`diagnose`, `mutate`, `check`, `samples: 3`, `minDrop: 0.08`, proportional `maxDefectRise`, `maxSteps`) | `{ value, initialDefects, finalDefects, acceptedSteps, steps, stoppedReason, trace, calls }` |
| `decider(decide, defaults?)` | Binds `decide` and default options (`model`, `samples`, `parallel`, `retries`, `provider`) to all primitives and combinators | Bound object with every function |

### Low-level primitives & utilities

| Function | Wire type | Returns |
| --- | --- | --- |
| `yesNo(item, statement, opts)` | `noul` | `{ probability, yes, missing, variance, values, samples, calls }` |
| `classify(item, options, opts)` | `choice` | `{ choice, probability, probabilities, missing, variance, samples, calls }` |
| `multiClassify(item, options, opts)` | `multi_choice` | `{ choices, probabilities, missing, variance, samples, calls }` |
| `rate(item, levels, opts)` | `score` | `{ score, normalized, levelIndex, level, probabilities, missing, variance, samples, calls }` |
| `locate(item, target, opts)` | `box` | `{ box: { top, bottom, left, right, width, height, center, area } \| null, missing, variance, samples, calls }` |
| `extract(item, spec, opts)` | `extract_*`, `multi_extract_*` | `{ value, missing, pNull, variance, samples, calls }` |
| `estimate(item, spec, opts)` | `extract_estimate`, `extract_forecast` | Distribution or forecast series `{ value, mean, median, p10, p90, ..., missing, variance, samples, calls }` |
| `askSampled(decide, request, opts)` | any `DecisionRequest` | Validated multi-sample buckets `{ questions, calls, truncated, model }` |
| `mapLimit(items, limit, fn, signal?)` | — | Order-preserving bounded concurrency with fail-fast sibling cancellation |
| `limitDecide(decide, limit)` | — | Wraps a `Decide` transport with a shared concurrency semaphore |
| `assetOf(input, format?)` | — | Data URL, raw base64, or `Uint8Array` → `DecisionAsset` (browser-safe) |
