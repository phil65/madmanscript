/**
 * End-to-end example: triage support tickets, rank candidate responses, break ties in a
 * bias-cancelled tournament, and route the top ticket.
 *
 * Offline (deterministic mock):
 *   bun packages/decide/examples/triage-and-rank.ts
 *
 * Live (OpenRouter Decisions API):
 *   OPENROUTER_API_KEY=... bun packages/decide/examples/triage-and-rank.ts --live
 */
import { decider, type ChoiceQuestion, type Decide, type DecisionAnswer, type NoulQuestion } from '../src/index.js'

interface Ticket {
  id: string
  subject: string
  body: string
  open: boolean
  categoryHint: 'billing' | 'bug' | 'feature'
}

const TICKETS: Ticket[] = [
  {
    id: 'T-101',
    subject: 'Charged twice on monthly invoice',
    body: 'Hello, my card was billed twice for order #4821 this morning. Please refund the duplicate charge urgently.',
    open: true,
    categoryHint: 'billing',
  },
  {
    id: 'T-102',
    subject: 'Export crashes on empty table',
    body: 'Clicking Export CSV on a filtered view with zero rows throws a TypeError and freezes the dialog.',
    open: true,
    categoryHint: 'bug',
  },
  {
    id: 'T-103',
    subject: 'Duplicate billing on annual renewal',
    body: 'We renewed yesterday and saw two identical $199 charges on our statement. Need a refund for the second one.',
    open: true,
    categoryHint: 'billing',
  },
  {
    id: 'T-104',
    subject: 'Dark mode icon suggestion',
    body: 'Would love a slightly softer contrast on the sidebar icons when dark mode is enabled. No rush!',
    open: true,
    categoryHint: 'feature',
  },
  {
    id: 'T-105',
    subject: 'Already closed refund request',
    body: 'Please refund my duplicate charge from last week.',
    open: false,
    categoryHint: 'billing',
  },
]

function createOfflineMockDecide(): Decide {
  return async (request) => {
    const text = typeof request.state === 'string' ? request.state : JSON.stringify(request.state ?? '')
    const lower = text.toLowerCase()
    const answers: Record<string, DecisionAnswer> = {}

    for (const [key, q] of Object.entries(request.questions)) {
      if (q.type === 'noul' || q.type === 'predicate') {
        const instr = String((q as NoulQuestion).instructions ?? '').toLowerCase()
        let p = 0.2
        if (
          instr.includes('actionable') ||
          instr.includes('urgent') ||
          instr.includes('refund') ||
          instr.includes('bug')
        ) {
          if (lower.includes('charged twice') || lower.includes('duplicate billing')) p = 0.92
          else if (lower.includes('crashes') || lower.includes('freezes')) p = 0.88
          else if (lower.includes('suggestion') || lower.includes('no rush')) p = 0.18
        }
        if (instr.includes('clear reproduction') || instr.includes('concrete details')) {
          if (lower.includes('#4821') || lower.includes('export csv')) p = 0.91
          else if (lower.includes('$199')) p = 0.84
          else p = 0.35
        }
        if (instr.includes('financial') || instr.includes('data loss')) {
          if (lower.includes('billed twice') || lower.includes('two identical')) p = 0.9
          else if (lower.includes('freezes')) p = 0.72
          else p = 0.1
        }
        answers[key] = { type: 'noul', noul: p }
      } else if (q.type === 'choice') {
        const cq = q as ChoiceQuestion
        const keys = Object.keys(cq.criteria)
        if (keys.includes('A') && keys.includes('B') && typeof request.state === 'object' && request.state !== null) {
          const pair = request.state as { A?: unknown; B?: unknown }
          const scoreOf = (s: unknown) => {
            const str = String(s).toLowerCase()
            let v = 0.4
            if (str.includes('urgently') || str.includes('#4821')) v += 0.35
            if (str.includes('freezes') || str.includes('typeerror')) v += 0.28
            if (str.includes('$199')) v += 0.22
            return v
          }
          const sA = scoreOf(pair.A)
          const sB = scoreOf(pair.B)
          // Deliberately inject +0.12 first-option bias to demonstrate swap cancellation.
          const rawA = Math.min(0.98, Math.max(0.02, 0.5 + (sA - sB) + 0.12))
          const rawB = 1 - rawA
          answers[key] = { type: 'choice', choice: rawA >= rawB ? 'A' : 'B', probabilities: { A: rawA, B: rawB } }
        } else {
          const probs: Record<string, number> = {}
          const isBilling = lower.includes('refund') || lower.includes('billed') || lower.includes('charges')
          const isBug = lower.includes('crashes') || lower.includes('typeerror')
          for (const k of keys) {
            if (k === 'billing') probs[k] = isBilling ? 0.86 : 0.07
            else if (k === 'bug') probs[k] = isBug ? 0.84 : 0.08
            else probs[k] = !isBilling && !isBug ? 0.85 : 0.07
          }
          const total = Object.values(probs).reduce((a, b) => a + b, 0)
          for (const k of keys) probs[k] = probs[k]! / total
          const best = keys.reduce((a, b) => (probs[b]! > probs[a]! ? b : a))
          answers[key] = { type: 'choice', choice: best, probabilities: probs }
        }
      }
    }
    return { model: 'mock/offline-decision', answers }
  }
}

function createOpenRouterDecide(apiKey: string): Decide {
  return async (request, opts) => {
    const res = await fetch('https://openrouter.ai/api/v1/decisions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model: '~typesafe/jev-latest', ...request }),
      signal: opts?.signal,
    })
    if (!res.ok) throw new Error(`OpenRouter Decisions API ${res.status}: ${await res.text()}`)
    return res.json()
  }
}

async function main(): Promise<void> {
  const live = process.argv.includes('--live')
  const apiKey = process.env.OPENROUTER_API_KEY
  if (live && !apiKey) {
    console.error('Set OPENROUTER_API_KEY to run with --live.')
    process.exit(1)
  }

  const d = decider(live ? createOpenRouterDecide(apiKey!) : createOfflineMockDecide(), { parallel: 4 })
  console.log(`Mode: ${live ? 'live (OpenRouter ~typesafe/jev-latest)' : 'offline mock'}\n`)

  // 1. Cheap-first funnel + top-2 diverse shortlist
  const ranked = await d.findBest(TICKETS, {
    must: [(t) => t.open],
    criteria: [
      {
        name: 'urgent',
        statement: 'This ticket reports an urgent billing or bug issue needing action.',
        must: 0.5,
        weight: 2,
      },
      { name: 'details', statement: 'This ticket includes concrete details or clear reproduction steps.', weight: 1 },
      { name: 'impact', statement: 'This issue causes financial impact or data loss.', weight: 1.5 },
    ],
    top: 2,
    diverse: (a, b) => (a.categoryHint === b.categoryHint ? 0.1 : 1.0),
    represent: (t) => `${t.subject}\n${t.body}`,
  })

  console.log('Top 2 diverse urgent tickets:')
  for (const r of ranked.ranked) {
    console.log(`  ${r.item.id} (score=${r.score.toFixed(3)}): ${r.item.subject}`)
  }
  console.log(`Dropped: ${ranked.dropped.map((x) => `${x.item.id} (${x.reason})`).join(', ')}`)

  // 2. Pairwise bias-cancelled tournament among the shortlist
  const shortlist = ranked.ranked.map((r) => r.item)
  const tourney = await d.tournament(shortlist, 'Which ticket should an on-call engineer handle first?', {
    represent: (t) => `${t.subject}\n${t.body}`,
  })
  if (tourney.winner) {
    console.log(
      `\nTournament winner: ${tourney.winner.item.id} (winRate=${tourney.winner.winRate?.toFixed(3)}, margin=${tourney.margin.toFixed(3)})`,
    )
    for (const pair of tourney.pairs) {
      if (pair.orderBias !== null) {
        console.log(`  Measured & cancelled order bias on (${pair.i}, ${pair.j}): ${pair.orderBias.toFixed(3)}`)
      }
    }

    // 3. Semantic routing of the winning ticket
    const routed = await d.route(
      tourney.winner.item,
      {
        billing: {
          description: 'Customer was double-charged or requests a refund.',
          handle: (t) => `Dispatch ${t.id} to billing-ops queue`,
        },
        bug: {
          description: 'Customer reports a software crash or broken UI.',
          handle: (t) => `Dispatch ${t.id} to engineering-oncall`,
        },
        feature: {
          description: 'Customer suggests a visual polish or enhancement.',
          handle: (t) => `Add ${t.id} to product backlog`,
        },
      },
      {
        minConfidence: 0.6,
        other: (t) => `Escalate ${t.id} for manual triage`,
        represent: (t) => `${t.subject}\n${t.body}`,
      },
    )
    console.log(`\nRouted -> ${routed.choice} (p=${routed.probability?.toFixed(3)}): ${String(routed.result)}`)
  }
}

await main()
