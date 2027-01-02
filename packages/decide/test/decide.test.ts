import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  askSampled,
  assetOf,
  classify,
  decider,
  estimate,
  extract,
  filter,
  findBest,
  improve,
  locate,
  mapLimit,
  multiClassify,
  rank,
  rate,
  route,
  tournament,
  yesNo,
  type ChoiceQuestion,
  type Decide,
  type DecisionAnswer,
  type DecisionResponse,
  type NoulQuestion,
} from '../src/index.js'

/** Deterministic LCG PRNG for reproducible stochastic jitter tests. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 0x100000000
  }
}

describe('core utilities: assetOf, mapLimit, askSampled', () => {
  test('assetOf converts data URLs, raw base64, and Uint8Array without Buffer', () => {
    const fromDataUrl = assetOf('data:image/png;base64,iVBORw0KGgo=')
    expect(fromDataUrl).toEqual({ type: 'image', format: 'png', data_base64: 'iVBORw0KGgo=' })

    const fromPdfUrl = assetOf('data:application/pdf;base64,JVBERi0xLjQ=')
    expect(fromPdfUrl).toEqual({ type: 'document', format: 'pdf', data_base64: 'JVBERi0xLjQ=' })

    const fromRaw = assetOf('AQID', 'webp')
    expect(fromRaw).toEqual({ type: 'image', format: 'webp', data_base64: 'AQID' })

    const fromBytes = assetOf(new Uint8Array([72, 101, 108, 108, 111]), 'jpeg')
    expect(fromBytes).toEqual({ type: 'image', format: 'jpeg', data_base64: 'SGVsbG8=' })

    expect(() => assetOf('not-a-data-url')).toThrow()
    expect(() => assetOf('data:text/plain;base64,SGVsbG8=')).toThrow()
    expect(() => assetOf('data:image/png,raw')).toThrow()
    expect(() => assetOf(new Uint8Array([1, 2]))).toThrow()
  })

  test('mapLimit enforces concurrency bound and preserves order', async () => {
    let active = 0
    let peak = 0
    const input = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
    const out = await mapLimit(input, 3, async (n) => {
      active++
      if (active > peak) peak = active
      await new Promise((r) => setTimeout(r, (10 - n) * 2))
      active--
      return n * 10
    })
    expect(peak).toBeLessThanOrEqual(3)
    expect(peak).toBeGreaterThanOrEqual(2)
    expect(out).toEqual(input.map((n) => n * 10))
  })

  test('mapLimit stops launching work when AbortSignal aborts', async () => {
    const controller = new AbortController()
    let started = 0
    const promise = mapLimit(
      [1, 2, 3, 4, 5, 6],
      2,
      async (n) => {
        started++
        if (n === 2) controller.abort(new Error('user cancelled'))
        await new Promise((r) => setTimeout(r, 20))
        return n
      },
      controller.signal,
    )
    await expect(promise).rejects.toThrow('user cancelled')
    expect(started).toBeLessThanOrEqual(3)
  })

  test('askSampled retries only refused/malformed questions and tracks stats', async () => {
    let call = 0
    const decide: Decide = async (req) => {
      call++
      const answers: Record<string, DecisionAnswer> = {}
      if ('a' in req.questions) {
        answers.a = call === 1 ? { type: 'refusal' } : { type: 'noul', noul: 0.8 }
      }
      if ('b' in req.questions) {
        answers.b = call === 1 ? { type: 'noul', noul: Number.NaN } : { type: 'noul', noul: 0.3 }
      }
      return { model: 'test/mock', answers }
    }

    const res = await askSampled(
      decide,
      {
        state: 'sample',
        questions: {
          a: { type: 'noul', instructions: 'Statement A' },
          b: { type: 'noul', instructions: 'Statement B' },
        },
      },
      { samples: 1, retries: 1 },
    )
    expect(res.calls).toBe(2)
    expect(res.questions.a.stats).toEqual({ requested: 1, valid: 1, refused: 1, malformed: 0 })
    expect(res.questions.b.stats).toEqual({ requested: 1, valid: 1, refused: 0, malformed: 1 })
    expect((res.questions.a.valid[0] as { noul: number }).noul).toBe(0.8)
    expect((res.questions.b.valid[0] as { noul: number }).noul).toBe(0.3)
  })
})

describe('low-level primitives and refusal/malformed safety', () => {
  test('yesNo averages multi-sample probabilities and computes variance', async () => {
    const seq = [0.76, 0.8, 0.84]
    let idx = 0
    const decide: Decide = async () => ({
      answers: { q: { type: 'noul', noul: seq[idx++]! } },
    })

    const res = await yesNo('Refund requested', 'Asks for a refund.', { decide, samples: 3, min: 0.75 })
    expect(res.missing).toBe(false)
    expect(res.yes).toBe(true)
    expect(res.probability).toBeCloseTo(0.8, 6)
    expect(res.variance).toBeCloseTo(0.0016, 6)
    expect(res.calls).toBe(3)
    expect(res.samples).toEqual({ requested: 3, valid: 3, refused: 0, malformed: 0 })
  })

  test('yesNo never treats refusals or out-of-range/NaN answers as 0.0', async () => {
    const badAnswers: unknown[] = [
      { type: 'refusal' },
      { type: 'noul', noul: Number.NaN },
      { type: 'noul', noul: -0.2 },
      { type: 'noul', noul: 1.4 },
      { type: 'score', score: 1 },
      undefined,
    ]
    for (const bad of badAnswers) {
      const decide: Decide = async () => ({ answers: { q: bad as DecisionAnswer } })
      const res = await yesNo('text', 'Check', { decide })
      expect(res.missing).toBe(true)
      expect(res.probability).toBeNull()
      expect(res.yes).toBe(false)
    }
  })

  test('classify validates probability distribution sums and rejects broken mass or negative values', async () => {
    const brokenCases: unknown[] = [
      { type: 'choice', choice: 'a', probabilities: { a: 0.2, b: 0.2 } }, // mass = 0.4
      { type: 'choice', choice: 'a', probabilities: { a: 0.8, b: 0.8 } }, // mass = 1.6
      { type: 'choice', choice: 'a', probabilities: { a: -0.1, b: 1.1 } }, // negative
      { type: 'choice', choice: 'a', probabilities: { a: Number.NaN, b: 1 } }, // NaN
      { type: 'choice', choice: 'unknown', probabilities: { a: 0.5, b: 0.5 } }, // unknown choice
      { type: 'refusal' },
    ]
    for (const bad of brokenCases) {
      const decide: Decide = async () => ({ answers: { q: bad as DecisionAnswer } })
      const res = await classify('item', { a: 'Option A', b: 'Option B' }, { decide })
      expect(res.missing).toBe(true)
      expect(res.choice).toBeNull()
      expect(res.probability).toBeNull()
      expect(res.probabilities).toBeNull()
    }

    // Valid multi-sample choice
    const dists = [
      { a: 0.72, b: 0.28 },
      { a: 0.68, b: 0.32 },
    ]
    let i = 0
    const goodDecide: Decide = async () => {
      const probs = dists[i++]!
      return { answers: { q: { type: 'choice', choice: 'a', probabilities: probs } } }
    }
    const ok = await classify('item', { a: 'Option A', b: 'Option B' }, { decide: goodDecide, samples: 2 })
    expect(ok.missing).toBe(false)
    expect(ok.choice).toBe('a')
    expect(ok.probability).toBeCloseTo(0.7, 6)
    expect(ok.probabilities?.b).toBeCloseTo(0.3, 6)
  })

  test('multiClassify averages independent probabilities and rejects missing option keys', async () => {
    const missingKeyDecide: Decide = async () => ({
      answers: { q: { type: 'multi_choice', choices: ['urgent'], probabilities: { urgent: 0.9 } } },
    })
    const bad = await multiClassify('mail', { urgent: 'Urgent', billing: 'Billing' }, { decide: missingKeyDecide })
    expect(bad.missing).toBe(true)

    const goodDecide: Decide = async () => ({
      answers: {
        q: {
          type: 'multi_choice',
          choices: ['urgent', 'billing'],
          probabilities: { urgent: 0.85, billing: 0.6, spam: 0.05 },
        },
      },
    })
    const ok = await multiClassify(
      'mail',
      { urgent: 'Urgent', billing: 'Billing', spam: 'Spam' },
      { decide: goodDecide, min: 0.5 },
    )
    expect(ok.missing).toBe(false)
    expect(ok.choices).toEqual(['urgent', 'billing'])
    expect(ok.probabilities?.spam).toBeCloseTo(0.05, 6)
  })

  test('rate normalizes score to [0, 1] and rejects out-of-range scores', async () => {
    const badDecide: Decide = async () => ({ answers: { q: { type: 'score', score: 5 } } })
    const bad = await rate('text', ['low', 'medium', 'high'], { decide: badDecide })
    expect(bad.missing).toBe(true)
    expect(bad.score).toBeNull()

    const goodDecide: Decide = async () => ({
      answers: {
        q: { type: 'score', score: 1.5, probabilities: { '0': 0.1, '1': 0.3, '2': 0.6 } },
      },
    })
    const ok = await rate('text', ['low', 'medium', 'high'], { decide: goodDecide })
    expect(ok.missing).toBe(false)
    expect(ok.score).toBeCloseTo(1.5, 6)
    expect(ok.normalized).toBeCloseTo(0.75, 6)
    expect(ok.levelIndex).toBe(2)
    expect(ok.level).toBe('high')
    expect(ok.probabilities).toEqual([0.1, 0.3, 0.6])
  })

  test('locate computes center, width, height, area and rejects inverted boxes', async () => {
    const badDecide: Decide = async () => ({
      answers: { q: { type: 'box', box: { top: 0.8, bottom: 0.2, left: 0.1, right: 0.5 } } },
    })
    const bad = await locate({ state: 'find button', assets: { img: assetOf('AQID', 'png') } }, 'Submit button', {
      decide: badDecide,
    })
    expect(bad.missing).toBe(true)
    expect(bad.box).toBeNull()

    const goodDecide: Decide = async () => ({
      answers: { q: { type: 'box', box: { top: 0.2, bottom: 0.6, left: 0.1, right: 0.5 } } },
    })
    const ok = await locate('find button', 'Submit button', { decide: goodDecide })
    expect(ok.missing).toBe(false)
    expect(ok.box?.width).toBeCloseTo(0.4, 6)
    expect(ok.box?.height).toBeCloseTo(0.4, 6)
    expect(ok.box?.area).toBeCloseTo(0.16, 6)
    expect(ok.box?.center.x).toBeCloseTo(0.3, 6)
    expect(ok.box?.center.y).toBeCloseTo(0.4, 6)
  })

  test('extract distinguishes valid null (absent value) from missing (refusal)', async () => {
    const absentDecide: Decide = async () => ({
      answers: { q: { type: 'extract_number', value: null, p_null: 0.94 } },
    })
    const absent = await extract(
      'No price mentioned.',
      { kind: 'number', instructions: 'Total amount', unit: 'EUR' },
      {
        decide: absentDecide,
      },
    )
    expect(absent.missing).toBe(false)
    expect(absent.value).toBeNull()
    expect(absent.pNull).toBeCloseTo(0.94, 6)

    const refusedDecide: Decide = async () => ({ answers: { q: { type: 'refusal' } } })
    const refused = await extract(
      'Total 42 EUR',
      { kind: 'number', instructions: 'Total amount' },
      {
        decide: refusedDecide,
      },
    )
    expect(refused.missing).toBe(true)
    expect(refused.value).toBeNull()

    const numDecide: Decide = async () => ({
      answers: { q: { type: 'extract_number', value: 42.5, p_null: 0.01 } },
    })
    const found = await extract(
      'Total 42.50 EUR',
      { kind: 'number', instructions: 'Total amount', unit: 'EUR' },
      {
        decide: numDecide,
      },
    )
    expect(found.missing).toBe(false)
    expect(found.value).toBeCloseTo(42.5, 6)

    const listDecide: Decide = async () => ({
      answers: { q: { type: 'multi_extract_text', value: ['Alice', 'Bob'] } },
    })
    const multi = await extract(
      'Alice met Bob',
      { kind: 'texts', instructions: 'Person names' },
      { decide: listDecide },
    )
    expect(multi.missing).toBe(false)
    expect(multi.value).toEqual(['Alice', 'Bob'])
  })

  test('estimate supports both scalar extract_estimate and multi-step extract_forecast', async () => {
    const estDecide: Decide = async () => ({
      answers: {
        q: {
          type: 'extract_estimate',
          value: 120,
          mean: 125,
          median: 120,
          p10: 90,
          p90: 170,
          p_below: 0.02,
          p_above: 0.03,
        },
      },
    })
    const est = await estimate(
      'Two-bedroom apartment near station',
      { instructions: 'Monthly rent in EUR', min: 50, max: 300, unit: 'EUR' },
      { decide: estDecide },
    )
    expect(est.missing).toBe(false)
    expect(est.value).toBe(120)
    expect(est.p10).toBe(90)
    expect(est.p90).toBe(170)

    const fcDecide: Decide = async () => ({
      answers: {
        q: {
          type: 'extract_forecast',
          value: [10, 12, 15],
          mean: [10.2, 12.4, 15.1],
          p10: [8, 9, 11],
          p90: [12, 15, 19],
        },
      },
    })
    const fc = await estimate(
      'Monthly signups: 6, 8, 9',
      { instructions: 'Next 3 months', min: 0, max: 100, horizon: 3, interval: 'month' },
      { decide: fcDecide },
    )
    expect(fc.missing).toBe(false)
    expect(fc.value).toEqual([10, 12, 15])
    expect(fc.p90).toEqual([12, 15, 19])
  })
})

describe('combinators: filter, findBest, rank, route, tournament, improve', () => {
  test('filter batches criteria in one request per item and drops refusals as reason "missing"', async () => {
    let requestCount = 0
    const decide: Decide = async (req) => {
      requestCount++
      const s = String(req.state)
      if (s === 'REFUSED') {
        return { answers: { c0: { type: 'refusal' }, c1: { type: 'noul', noul: 0.9 } } }
      }
      const p0 = s.includes('refund') ? 0.9 : 0.1
      const p1 = s.includes('order') ? 0.85 : 0.2
      return { answers: { c0: { type: 'noul', noul: p0 }, c1: { type: 'noul', noul: p1 } } }
    }

    const res = await filter(
      ['refund for order 1', 'refund without id', 'REFUSED', 'general hello'],
      ['Asks for a refund.', 'Mentions an order number.'],
      { decide, min: 0.7 },
    )
    expect(requestCount).toBe(4) // 1 batched request per item, NOT 2 per item
    expect(res.kept).toEqual(['refund for order 1'])
    expect(res.dropped.map((d) => [d.item, d.reason])).toEqual([
      ['refund without id', 'below_min'],
      ['REFUSED', 'missing'],
      ['general hello', 'below_min'],
    ])
    const refusedRow = res.results.find((r) => r.item === 'REFUSED')!
    expect(refusedRow.missing).toBe(true)
    expect(refusedRow.probability).toBeNull()
  })

  test('findBest runs cheap JS must predicates BEFORE represent or decide', async () => {
    const represented: string[] = []
    const decided: string[] = []
    const items = [
      { id: 'broken-1', valid: false, quality: 0.99 },
      { id: 'ok-1', valid: true, quality: 0.7 },
      { id: 'broken-2', valid: false, quality: 0.99 },
      { id: 'ok-2', valid: true, quality: 0.92 },
    ]
    const decide: Decide = async (req) => {
      const id = String(req.state)
      decided.push(id)
      const item = items.find((x) => x.id === id)!
      return { answers: { c0: { type: 'noul', noul: item.quality } } }
    }

    const res = await findBest(items, {
      decide,
      must: [async (x) => x.valid],
      criteria: [{ name: 'quality', statement: 'Looks crisp and well-composed.' }],
      represent: (x) => {
        represented.push(x.id)
        return x.id
      },
    })

    expect(represented).toEqual(['ok-1', 'ok-2'])
    expect(decided).toEqual(['ok-1', 'ok-2'])
    expect(res.best?.item.id).toBe('ok-2')
    expect(res.calls).toBe(2)
    expect(res.dropped.map((d) => [d.item.id, d.reason, d.failedPredicate])).toEqual([
      ['broken-1', 'must_predicate', 0],
      ['broken-2', 'must_predicate', 0],
    ])
  })

  test('findBest screen stage filters cheap text before expensive image represent', async () => {
    const expensiveRenders: string[] = []
    const items = [
      { id: 'a', summary: 'good text', imgScore: 0.7 },
      { id: 'b', summary: 'bad text', imgScore: 0.99 },
      { id: 'c', summary: 'great text', imgScore: 0.95 },
    ]
    const decide: Decide = async (req) => {
      const instr = String((req.questions.c0 as NoulQuestion).instructions)
      if (instr.includes('summary')) {
        const s = String(req.state)
        return { answers: { c0: { type: 'noul', noul: s.includes('bad') ? 0.1 : 0.85 } } }
      }
      const id = String(req.state)
      const item = items.find((x) => x.id === id)!
      return { answers: { c0: { type: 'noul', noul: item.imgScore } } }
    }

    const res = await findBest(items, {
      decide,
      screen: {
        represent: (x) => x.summary,
        criteria: ['The summary is coherent and on-topic.'],
        min: 0.5,
      },
      represent: (x) => {
        expensiveRenders.push(x.id)
        return { state: x.id, assets: { render: assetOf('AQID', 'png') } }
      },
      criteria: ['The rendered image looks sharp.'],
    })

    expect(expensiveRenders).toEqual(['a', 'c'])
    expect(res.best?.item.id).toBe('c')
    expect(res.dropped.find((d) => d.item.id === 'b')?.reason).toBe('screen_failed')
  })

  test('findBest with top: 3 and diverse selects distinct survivors instead of near-clones', async () => {
    const items = [
      { id: 'red-1', cluster: 'red', score: 0.96 },
      { id: 'red-2', cluster: 'red', score: 0.95 },
      { id: 'red-3', cluster: 'red', score: 0.94 },
      { id: 'blue-1', cluster: 'blue', score: 0.88 },
      { id: 'green-1', cluster: 'green', score: 0.85 },
    ]
    const decide: Decide = async (req) => {
      const item = items.find((x) => x.id === String(req.state))!
      return { answers: { c0: { type: 'noul', noul: item.score } } }
    }

    const withoutDiverse = await findBest(items, {
      decide,
      criteria: ['Looks great.'],
      top: 3,
      represent: (x) => x.id,
    })
    expect(withoutDiverse.ranked.map((r) => r.item.id)).toEqual(['red-1', 'red-2', 'red-3'])

    const withDiverse = await findBest(items, {
      decide,
      criteria: ['Looks great.'],
      top: 3,
      diverse: (a, b) => (a.cluster === b.cluster ? 0.02 : 1.0),
      represent: (x) => x.id,
    })
    expect(withDiverse.ranked.map((r) => r.item.id)).toEqual(['red-1', 'blue-1', 'green-1'])
  })

  test('rank enforces per-criterion must floors, weights, and refusal drops', async () => {
    const scores: Record<string, [number | 'refusal', number]> = {
      'fast-ugly': [0.98, 0.2], // fails must on c1 (0.6)
      balanced: [0.8, 0.85], // weighted: (0.8*1 + 0.85*3)/4 = 0.8375
      'clean-slow': [0.6, 0.95], // weighted: (0.6*1 + 0.95*3)/4 = 0.8625
      refused: ['refusal', 0.9],
    }
    const decide: Decide = async (req) => {
      const [s0, s1] = scores[String(req.state)]!
      return {
        answers: {
          c0: s0 === 'refusal' ? { type: 'refusal' } : { type: 'noul', noul: s0 },
          c1: { type: 'noul', noul: s1 },
        },
      }
    }

    const res = await rank(['fast-ugly', 'balanced', 'clean-slow', 'refused'], {
      decide,
      criteria: [
        { name: 'speed', statement: 'Fast to read.', weight: 1 },
        { name: 'clarity', statement: 'Clear and accurate.', weight: 3, must: 0.6 },
      ],
    })
    expect(res.ranked.map((r) => r.item)).toEqual(['clean-slow', 'balanced'])
    expect(res.best?.score).toBeCloseTo(0.8625, 6)
    expect(res.dropped.map((d) => [d.item, d.reason])).toEqual([
      ['fast-ugly', 'criterion_must'],
      ['refused', 'missing'],
    ])
  })

  test('route dispatches to matching handler, falls back to other below minConfidence, and handles refusals', async () => {
    const makeDecide =
      (probs: Record<string, number> | 'refusal'): Decide =>
      async () => {
        if (probs === 'refusal') return { answers: { q: { type: 'refusal' } } }
        const choice = Object.entries(probs).sort((a, b) => b[1] - a[1])[0]![0]
        return { answers: { q: { type: 'choice', choice, probabilities: probs } } }
      }

    const cases = {
      refund: { description: 'Refund request', handle: (t: string) => `REFUND:${t}` },
      bug: { description: 'Bug report', handle: (t: string) => `BUG:${t}` },
    }

    const hit = await route('ticket-1', cases, {
      decide: makeDecide({ refund: 0.85, bug: 0.15 }),
      minConfidence: 0.7,
      other: (t) => `HUMAN:${t}`,
    })
    expect(hit.matched).toBe(true)
    expect(hit.choice).toBe('refund')
    expect(hit.result).toBe('REFUND:ticket-1')

    const low = await route('ticket-2', cases, {
      decide: makeDecide({ refund: 0.55, bug: 0.45 }),
      minConfidence: 0.7,
      other: (t, info) => `HUMAN:${t}:${info.topChoice}`,
    })
    expect(low.matched).toBe(false)
    expect(low.fallback).toBe(true)
    expect(low.choice).toBeNull()
    expect(low.topChoice).toBe('refund')
    expect(low.result).toBe('HUMAN:ticket-2:refund')

    const refused = await route('ticket-3', cases, {
      decide: makeDecide('refusal'),
      minConfidence: 0.7,
      other: () => 'SHOULD_NOT_RUN',
    })
    expect(refused.missing).toBe(true)
    expect(refused.choice).toBeNull()
    expect(refused.result).toBeUndefined()
  })

  test('tournament cancels +0.20 first-option bias via (A, B) + (B, A) swap averaging', async () => {
    // True qualities: gamma (0.65) > beta (0.55) > alpha (0.45).
    // Notice the weakest item is first, and the model ALWAYS adds +0.20 bias to Option A!
    // Without swap, A beats B on EVERY pair (0.5 + (0.45 - 0.65) + 0.20 = 0.50, or with 0.08 gap: 0.62 > 0.5!).
    const trueQuality: Record<string, number> = { alpha: 0.42, beta: 0.5, gamma: 0.58 }

    const biasedDecide: Decide = async (req) => {
      const state = req.state as { A: string; B: string }
      const qA = trueQuality[state.A]!
      const qB = trueQuality[state.B]!
      const pA = Math.min(0.99, Math.max(0.01, 0.5 + (qA - qB) + 0.2))
      const pB = 1 - pA
      return {
        answers: {
          q: { type: 'choice', choice: pA >= pB ? 'A' : 'B', probabilities: { A: pA, B: pB } },
        },
      }
    }

    // Without swap, first-position bias wrongly crowns alpha over gamma!
    const unswapped = await tournament(['alpha', 'beta', 'gamma'], 'Which is better?', {
      decide: biasedDecide,
      swap: false,
    })
    expect(unswapped.winner?.item).toBe('alpha')

    // With swap: true (default), bias cancels out cleanly and gamma wins!
    const swapped = await tournament(['alpha', 'beta', 'gamma'], 'Which is better?', {
      decide: biasedDecide,
    })
    expect(swapped.winner?.item).toBe('gamma')
    expect(swapped.ranked.map((r) => r.item)).toEqual(['gamma', 'beta', 'alpha'])
    // gamma mean winRate = (0.58 + 0.66) / 2 = 0.62; beta mean winRate = (0.42 + 0.58) / 2 = 0.50 -> margin = 0.12
    expect(swapped.margin).toBeCloseTo(0.12, 4)
    // Order bias measured on every pair should be ~0.40 (+0.20 vs -0.20).
    for (const p of swapped.pairs) {
      expect(p.orderBias).toBeCloseTo(0.4, 4)
    }
    // Check asset namespacing works too without collisions.
    const assetSeen: string[][] = []
    const assetDecide: Decide = async (req) => {
      assetSeen.push(Object.keys(req.assets ?? {}).sort())
      return { answers: { q: { type: 'choice', choice: 'A', probabilities: { A: 0.6, B: 0.4 } } } }
    }
    await tournament(['x', 'y'], 'Better image?', {
      decide: assetDecide,
      represent: (name) => ({ state: name, assets: { img: assetOf('AQID', 'png') } }),
    })
    expect(assetSeen).toEqual([
      ['a_img', 'b_img'],
      ['a_img', 'b_img'],
    ])
  })

  test('improve achieves 0% false accepts under stochastic ±0.04 jitter on no-op mutations', async () => {
    const rng = makeRng(42)
    // No-op mutator: returns the exact same state, while the decision model adds uniform ±0.04 noise every call.
    const noisyNoOpDecide: Decide = async () => {
      const jitter1 = (rng() * 2 - 1) * 0.04
      const jitter2 = (rng() * 2 - 1) * 0.04
      return {
        answers: {
          d0: { type: 'noul', noul: 0.55 + jitter1 },
          d1: { type: 'noul', noul: 0.35 + jitter2 },
        },
      }
    }

    const res = await improve(
      { version: 0 },
      {
        decide: noisyNoOpDecide,
        diagnose: {
          overlap: 'Labels overlap.',
          clipping: 'Elements are clipped.',
        },
        // Default samples = 3, default minDrop = 0.08
        mutate: (cur) => ({ version: cur.version + 1 }),
        maxSteps: 30,
        represent: (x) => `v${x.version}`,
      },
    )

    expect(res.acceptedSteps).toBe(0)
    expect(res.value).toEqual({ version: 0 })
    expect(res.trace.length).toBe(30)
    expect(res.trace.every((t) => !t.accepted && t.reason === 'insufficient_drop')).toBe(true)
  })

  test('improve accepts real repairs, rejects regressions, runs cheap check before decide, and rejects refusals', async () => {
    interface Draft {
      overlap: number
      clipped: number
      valid: boolean
      refuse?: boolean
    }

    let decideCalls = 0
    const decide: Decide = async (req) => {
      decideCalls++
      const d = req.state as unknown as Draft
      if (d.refuse) {
        return { answers: { d0: { type: 'refusal' }, d1: { type: 'noul', noul: 0.05 } } }
      }
      return {
        answers: {
          d0: { type: 'noul', noul: d.overlap },
          d1: { type: 'noul', noul: d.clipped },
        },
      }
    }

    // Step 1: breaks hard check -> rejected at 0 decide calls
    // Step 2: model refuses -> rejected as 'missing' (never mistaken for 0.0 defect!)
    // Step 3: drops overlap by 0.12 but raises clipped by 0.25 (> 0.12 * 0.5) -> rejected as 'regression'
    // Step 4: drops overlap from 0.80 -> 0.10 with tiny 0.03 clipped rise (<= 0.70 * 0.5) -> accepted!
    // Step 5: worst defect is now clipped (0.13 <= target 0.15) -> converges before step 5!
    const proposals: Draft[] = [
      { overlap: 0.0, clipped: 0.0, valid: false },
      { overlap: 0.0, clipped: 0.0, valid: true, refuse: true },
      { overlap: 0.68, clipped: 0.35, valid: true },
      { overlap: 0.1, clipped: 0.13, valid: true },
    ]
    let pIdx = 0

    const res = await improve<Draft>(
      { overlap: 0.8, clipped: 0.1, valid: true },
      {
        decide,
        samples: 2,
        diagnose: {
          overlap: 'Labels overlap.',
          clipped: 'Text is clipped.',
        },
        mutate: () => proposals[pIdx++],
        check: (cand) => (cand.valid ? true : { ok: false, reason: 'invalid geometry' }),
        maxSteps: 6,
        represent: (d) => d as unknown as Record<string, unknown>,
      },
    )

    expect(res.stoppedReason).toBe('converged')
    expect(res.acceptedSteps).toBe(1)
    expect(res.value).toEqual({ overlap: 0.1, clipped: 0.13, valid: true })
    expect(res.trace.map((t) => t.reason)).toEqual(['check_failed', 'missing', 'regression', 'accepted'])
    expect(res.trace[0]!.calls).toBe(0)
    expect(res.trace[0]!.checkReason).toBe('invalid geometry')
    expect(res.trace[3]!.before).toEqual({ overlap: 0.8, clipped: 0.1 })
    expect(res.trace[3]!.after).toEqual({ overlap: 0.1, clipped: 0.13 })
    expect(res.trace[3]!.drop).toBeCloseTo(0.7, 6)
    // 1 initial + 3 evaluated mutations (step 1 skipped by check) * 2 samples = 8 calls
    expect(decideCalls).toBe(8)
    expect(res.calls).toBe(8)
  })

  test('decider binds transport and defaults cleanly across primitives and combinators', async () => {
    const modelsSeen: (string | undefined)[] = []
    const decide: Decide = async (req): Promise<DecisionResponse> => {
      modelsSeen.push(req.model)
      const firstKey = Object.keys(req.questions)[0]!
      const q = req.questions[firstKey]!
      if (q.type === 'choice') {
        const keys = Object.keys((q as ChoiceQuestion).criteria)
        const probs: Record<string, number> = {}
        keys.forEach((k, i) => {
          probs[k] = i === 0 ? 0.9 : 0.1 / Math.max(1, keys.length - 1)
        })
        return { answers: { [firstKey]: { type: 'choice', choice: keys[0]!, probabilities: probs } } }
      }
      return { answers: { [firstKey]: { type: 'noul', noul: 0.85 } } }
    }

    const d = decider(decide, { model: '~typesafe/jev-latest', samples: 2 })
    const yn = await d.yesNo('hello', 'Is a greeting.')
    const filtered = await d.filter(['hello'], 'Is a greeting.')
    const routed = await d.route('hello', { hi: 'A greeting', bye: 'A farewell' })

    expect(yn.yes).toBe(true)
    expect(yn.calls).toBe(2)
    expect(filtered.kept).toEqual(['hello'])
    expect(routed.choice).toBe('hi')
    expect(modelsSeen.every((m) => m === '~typesafe/jev-latest')).toBe(true)
  })

  test('AbortSignal cancels filter, findBest, tournament, and improve', async () => {
    const controller = new AbortController()
    controller.abort(new Error('stopped'))
    const decide: Decide = async () => {
      throw new Error('should not be called')
    }

    await expect(filter(['a'], 'stmt', { decide, signal: controller.signal })).rejects.toThrow('stopped')
    await expect(findBest(['a'], { decide, criteria: ['stmt'], signal: controller.signal })).rejects.toThrow('stopped')
    await expect(tournament(['a', 'b'], 'better?', { decide, signal: controller.signal })).rejects.toThrow('stopped')
    await expect(
      improve('a', { decide, diagnose: { d: 'bad' }, mutate: (x) => x, signal: controller.signal }),
    ).rejects.toThrow('stopped')
  })

  test('tournament records refused pairs as missing without coercing to 0.0', async () => {
    const decide: Decide = async (req) => {
      const pair = req.state as { A: string; B: string }
      if (pair.A === 'x' || pair.B === 'x') {
        return { answers: { q: { type: 'refusal' } } }
      }
      return {
        answers: {
          q: {
            type: 'choice',
            choice: pair.A === 'y' ? 'A' : 'B',
            probabilities: pair.A === 'y' ? { A: 0.8, B: 0.2 } : { A: 0.2, B: 0.8 },
          },
        },
      }
    }
    const res = await tournament(['x', 'y', 'z'], 'Which is better?', { decide })
    expect(res.missingPairs).toBe(2)
    expect(res.winner?.item).toBe('y')
    expect(res.winner?.winRate).toBeCloseTo(0.8, 6)
    const xEntry = res.ranked.find((r) => r.item === 'x')!
    expect(xEntry.winRate).toBeNull()
    expect(xEntry.missingComparisons).toBe(2)
  })

  test('packages/decide/src is browser-safe (no Node/Bun imports or globals, no fetch)', () => {
    const srcDir = join(import.meta.dir, '..', 'src')
    const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThanOrEqual(4)
    for (const file of files) {
      const raw = readFileSync(join(srcDir, file), 'utf8')
      const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
      expect(code).not.toMatch(/from\s+['"]node:/)
      expect(code).not.toMatch(/\bBun\./)
      expect(code).not.toMatch(/\bBuffer\b/)
      expect(code).not.toMatch(/\bprocess\./)
      expect(code).not.toMatch(/\bfetch\s*\(/)
    }
  })
})

describe('cross-review regression tests', () => {
  test('1. parallel caps total concurrent decide calls even with nested samples > 1', async () => {
    let active = 0
    let peak = 0
    const decide: Decide = async () => {
      active++
      if (active > peak) peak = active
      await new Promise((r) => setTimeout(r, 15))
      active--
      return { answers: { c0: { type: 'noul', noul: 0.9 } } }
    }

    const res = await filter(['a', 'b', 'c', 'd', 'e', 'f'], 'Pass', { decide, parallel: 4, samples: 3 })
    expect(res.kept.length).toBe(6)
    expect(res.calls).toBe(18)
    expect(peak).toBeLessThanOrEqual(4)
  })

  test('2. improve catches newly introduced defects and accepts resolved sparse defects', async () => {
    const dummyDecide: Decide = async () => ({ answers: {} })
    const seq: Record<string, number>[] = [
      { overlap: 0.8, clipped: 0.3 }, // initial
      { overlap: 0.1, clipped: 0.3, glare: 0.9 }, // new defect introduced -> regression!
      { overlap: 0.1 }, // clipped resolved and omitted -> accepted!
    ]
    let stepIdx = 0
    const res = await improve('v0', {
      decide: dummyDecide,
      diagnose: () => seq[stepIdx++]!,
      mutate: (cur, { step }) => `${cur}->v${step}`,
      maxSteps: 3,
    })
    expect(res.trace.map((t) => t.reason)).toEqual(['regression', 'accepted'])
    expect(res.stoppedReason).toBe('converged')
    expect(res.value).toBe('v0->v2')
  })

  test('3. extract uses modal value (not mean) for sampled numbers', async () => {
    const readings = [42, 42, 420]
    let i = 0
    const decide: Decide = async () => ({
      answers: { q: { type: 'extract_number', value: readings[i++]! } },
    })
    const res = await extract(
      'Invoice: 42 EUR (subtotal 420)',
      { kind: 'number', instructions: 'Amount due' },
      {
        decide,
        samples: 3,
      },
    )
    expect(res.missing).toBe(false)
    expect(res.value).toBe(42)
    expect(res.variance).toBeGreaterThan(0)
  })

  test('4. choice without probabilities honors confidence and never fabricates 1.0 certainty', async () => {
    const lowConfDecide: Decide = async () => ({
      answers: { q: { type: 'choice', choice: 'refund', confidence: 0.4 } },
    })
    const cases = {
      refund: { description: 'Refund', handle: () => 'HANDLED' },
      bug: { description: 'Bug', handle: () => 'BUG' },
    }
    const r1 = await route('msg', cases, {
      decide: lowConfDecide,
      minConfidence: 0.7,
      other: () => 'FALLBACK',
    })
    expect(r1.fallback).toBe(true)
    expect(r1.choice).toBeNull()
    expect(r1.probability).toBeCloseTo(0.4, 6)
    expect(r1.probabilities).toBeNull()
    expect(r1.result).toBe('FALLBACK')

    const noProbNoConfDecide: Decide = async () => ({
      answers: { q: { type: 'choice', choice: 'refund' } },
    })
    const r2 = await route('msg', cases, {
      decide: noProbNoConfDecide,
      minConfidence: 0.7,
      other: () => 'FALLBACK_UNKNOWN_CONF',
    })
    expect(r2.fallback).toBe(true)
    expect(r2.probability).toBeNull()
    expect(r2.result).toBe('FALLBACK_UNKNOWN_CONF')
  })

  test('5. truncated is surfaced on results and invalidates truncated tournament pairs by default', async () => {
    const truncDecide: Decide = async (req) => {
      const firstKey = Object.keys(req.questions)[0]!
      const q = req.questions[firstKey]!
      return {
        truncated: true,
        answers: {
          [firstKey]:
            q.type === 'choice'
              ? { type: 'choice', choice: 'A', probabilities: { A: 0.9, B: 0.1 } }
              : { type: 'noul', noul: 0.8 },
        },
      }
    }

    const yn = await yesNo('very long doc', 'Valid?', { decide: truncDecide })
    expect(yn.truncated).toBe(true)

    const tourney = await tournament(['longA', 'longB'], 'Which is better?', { decide: truncDecide })
    expect(tourney.truncated).toBe(true)
    expect(tourney.missingPairs).toBe(1)
    expect(tourney.winner).toBeNull()
    expect(tourney.pairs[0]?.missing).toBe(true)
    expect(tourney.pairs[0]?.truncated).toBe(true)
  })

  test('6. mapLimit fails fast on first error and cancels hanging sibling workers', async () => {
    let siblingAborted = false
    const start = Date.now()
    const promise = mapLimit([0, 1], 2, async (item, _idx, signal) => {
      if (item === 0) throw new Error('401 Unauthorized')
      return new Promise<number>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for abort')), 5000)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            siblingAborted = true
            reject(new Error('sibling cancelled'))
          },
          { once: true },
        )
      })
    })
    await expect(promise).rejects.toThrow('401 Unauthorized')
    expect(siblingAborted).toBe(true)
    expect(Date.now() - start).toBeLessThan(1000)
  })

  test('7. selectDiverse sanitizes NaN distances to 0 and scales small metrics cleanly', async () => {
    const items = [
      { id: 'best', style: 0.0, score: 0.95 },
      { id: 'nan-bad', style: Number.NaN, score: 0.1 },
      { id: 'near-clone', style: 0.005, score: 0.92 },
      { id: 'distinct-small', style: 0.08, score: 0.88 },
    ]
    const decide: Decide = async (req) => {
      const item = items.find((x) => x.id === String(req.state))!
      return { answers: { c0: { type: 'noul', noul: item.score } } }
    }
    const res = await findBest(items, {
      decide,
      criteria: ['Good'],
      top: 2,
      diverse: (a, b) => Math.abs(a.style - b.style),
      represent: (x) => x.id,
    })
    // 'nan-bad' must NOT beat 'distinct-small' or 'near-clone', and 'distinct-small' beats 'near-clone' despite small scale!
    expect(res.ranked.map((r) => r.item.id)).toEqual(['best', 'distinct-small'])
  })

  test('8. decider preserves bound defaults when call options pass explicit undefined', async () => {
    const controller = new AbortController()
    let seenModel: string | undefined
    let seenSignal: AbortSignal | undefined
    const decide: Decide = async (req, opts) => {
      seenModel = req.model
      seenSignal = opts?.signal
      return { answers: { q: { type: 'noul', noul: 0.9 } } }
    }
    const d = decider(decide, { model: 'liquid/d1.2', signal: controller.signal })
    await d.yesNo('hi', 'Greeting', { model: undefined, signal: undefined })
    expect(seenModel).toBe('liquid/d1.2')
    expect(seenSignal).toBeDefined()
    controller.abort(new Error('bound abort'))
    await expect(d.yesNo('hi', 'Greeting', { signal: undefined })).rejects.toThrow('bound abort')
  })

  test('9. toRepresentation preserves plain { state: "open" } domain objects and handles extra keys with assets', async () => {
    let seenState: unknown
    let seenAssets: unknown
    const decide: Decide = async (req) => {
      seenState = req.state
      seenAssets = req.assets
      return { answers: { q: { type: 'noul', noul: 0.8 }, c0: { type: 'noul', noul: 0.8 } } }
    }

    // Domain object { state: 'open' } passed directly keeps its field name.
    await yesNo({ state: 'open' }, 'Is open?', { decide })
    expect(seenState).toEqual({ state: 'open' })
    expect(seenAssets).toBeUndefined()

    // represent returning an object with { state, assets, extra } extracts assets instead of dumping base64 into state.
    await filter([{ id: 1 }], 'Has image?', {
      decide,
      represent: () =>
        ({ state: 'caption', assets: { img: assetOf('AQID', 'png') }, id: 1 }) as unknown as {
          state: string
          assets: Record<string, ReturnType<typeof assetOf>>
        },
    })
    expect(seenState).toBe('caption')
    expect(seenAssets).toEqual({ img: { type: 'image', format: 'png', data_base64: 'AQID' } })
  })

  test('10. improve requires minValidSamples (default ceil(samples/2)) and records validSamples in trace', async () => {
    let callNum = 0
    const decide: Decide = async (req) => {
      callNum++
      const v = String(req.state)
      if (v === 'initial') return { answers: { d0: { type: 'noul', noul: 0.8 } } }
      // For candidate: 2 of 3 samples refuse, only 1 lucky low sample succeeds (< minValidSamples = 2)!
      const sampleInStep = (callNum - 4) % 3
      if (sampleInStep < 2) return { answers: { d0: { type: 'refusal' } } }
      return { answers: { d0: { type: 'noul', noul: 0.1 } } }
    }

    const res = await improve('initial', {
      decide,
      samples: 3,
      diagnose: { overlap: 'Labels overlap.' },
      mutate: () => 'cand',
      maxSteps: 1,
    })
    expect(res.acceptedSteps).toBe(0)
    expect(res.value).toBe('initial')
    expect(res.trace[0]?.reason).toBe('missing')
    expect(res.trace[0]?.validSamples).toEqual({ overlap: 1 })
  })
})
