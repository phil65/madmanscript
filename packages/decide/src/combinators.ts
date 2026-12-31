/**
 * Semantic combinators over decision models:
 * `filter`, `findBest`, `rank`, `route`, `tournament`, `improve`, and `decider`.
 *
 * Every combinator takes explicit plain-English criteria — zero hidden prompt generation from variable names.
 */
import {
  DEFAULT_PARALLEL,
  askSampled,
  classify,
  estimate,
  extract,
  limitDecide,
  locate,
  mapLimit,
  meanOf,
  multiClassify,
  rate,
  sampleVariance,
  throwIfAborted,
  toRepresentation,
  yesNo,
  type ClassifyOptions,
  type EstimateResult,
  type EstimateSpec,
  type ExtractKind,
  type ExtractSpec,
  type ForecastResult,
  type ForecastSpec,
  type MultiClassifyOptions,
  type RateOptions,
  type YesNoOptions,
} from './core.js'
import type {
  ChoiceAnswer,
  ChoiceQuestion,
  Decide,
  DecideOptions,
  DecisionAsset,
  DecisionRequest,
  DecisionText,
  Item,
  NoulAnswer,
  NoulQuestion,
  Represent,
  Representation,
  SampleStats,
} from './types.js'

function requestWithOptions<Q extends Record<string, NoulQuestion | ChoiceQuestion>>(
  rep: Representation,
  questions: Q,
  opts: DecideOptions,
): DecisionRequest<Q> {
  const req: DecisionRequest<Q> = {
    state: rep.state,
    questions,
  }
  if (rep.assets && Object.keys(rep.assets).length > 0) req.assets = rep.assets
  if (opts.model !== undefined) req.model = opts.model
  if (opts.referenceDate !== undefined) req.reference_date = opts.referenceDate
  if (opts.provider !== undefined) req.provider = opts.provider
  return req
}

// ---------------------------------------------------------------------------
// filter
// ---------------------------------------------------------------------------

export interface FilterCriterion {
  statement: DecisionText
  /** Minimum probability to pass this criterion (overrides `opts.min`). */
  min?: number
  trueCriteria?: DecisionText
  falseCriteria?: DecisionText
}

export type FilterCriteriaInput = DecisionText | FilterCriterion | readonly (DecisionText | FilterCriterion)[]

export interface FilterOptions<T> extends DecideOptions {
  /** Default minimum probability threshold. Default `0.5`. */
  min?: number
  represent?: Represent<T>
}

export interface FilterCriterionScore {
  statement: DecisionText
  probability: number | null
  variance: number
  passed: boolean
  missing: boolean
  samples: SampleStats
}

export interface FilterItemResult<T> {
  item: T
  index: number
  passed: boolean
  /** True if any criterion had zero valid samples (refused/malformed; never coerced to `0.0`). */
  missing: boolean
  truncated: boolean
  reason?: 'below_min' | 'missing'
  /** Minimum probability across all criteria (or `null` if any criterion is missing). */
  probability: number | null
  criteria: FilterCriterionScore[]
  variance: number
  calls: number
}

export interface FilterResult<T> {
  kept: T[]
  dropped: FilterItemResult<T>[]
  results: FilterItemResult<T>[]
  truncated: boolean
  calls: number
}

function normalizeFilterCriteria(input: FilterCriteriaInput): FilterCriterion[] {
  const list = Array.isArray(input) ? input : [input]
  if (list.length === 0) {
    throw new TypeError('filter: criteria must contain at least one statement')
  }
  return list.map((entry) => {
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry) && 'statement' in entry) {
      return entry as FilterCriterion
    }
    return { statement: entry as DecisionText }
  })
}

/**
 * Keeps items satisfying one or more explicit statements (all evaluated in one batched request per item).
 * Refused or malformed items are dropped with `reason: 'missing'` and never silently scored as `0.0`.
 */
export async function filter<T>(
  items: readonly T[],
  criteria: FilterCriteriaInput,
  opts: FilterOptions<T>,
): Promise<FilterResult<T>> {
  const specs = normalizeFilterCriteria(criteria)
  const defaultMin = opts.min ?? 0.5
  const parallel = opts.parallel ?? DEFAULT_PARALLEL
  const sharedDecide = limitDecide(opts.decide, parallel)

  const results = await mapLimit(
    items,
    parallel,
    async (item, index, innerSignal): Promise<FilterItemResult<T>> => {
      throwIfAborted(innerSignal)
      const rep = await toRepresentation(item, index, opts.represent)
      const questions: Record<string, NoulQuestion> = {}
      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!
        questions[`c${i}`] = {
          type: 'noul',
          instructions: spec.statement,
          ...(spec.trueCriteria !== undefined || spec.falseCriteria !== undefined
            ? {
                criteria: {
                  ...(spec.trueCriteria !== undefined ? { true: spec.trueCriteria } : {}),
                  ...(spec.falseCriteria !== undefined ? { false: spec.falseCriteria } : {}),
                },
              }
            : {}),
        }
      }

      const sampled = await askSampled(sharedDecide, requestWithOptions(rep, questions, opts), {
        ...opts,
        signal: innerSignal,
      })
      const criterionResults: FilterCriterionScore[] = []
      let anyMissing = false
      let allPassed = true
      let minProb = Infinity
      const variances: number[] = []

      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!
        const bucket = sampled.questions[`c${i}`]!
        const vals = (bucket.valid as NoulAnswer[]).map((a) => a.noul)
        if (vals.length === 0) {
          anyMissing = true
          allPassed = false
          criterionResults.push({
            statement: spec.statement,
            probability: null,
            variance: 0,
            passed: false,
            missing: true,
            samples: bucket.stats,
          })
          continue
        }
        const prob = meanOf(vals)
        const variance = sampleVariance(vals)
        const threshold = spec.min ?? defaultMin
        const passed = prob >= threshold
        if (!passed) allPassed = false
        if (prob < minProb) minProb = prob
        variances.push(variance)
        criterionResults.push({
          statement: spec.statement,
          probability: prob,
          variance,
          passed,
          missing: false,
          samples: bucket.stats,
        })
      }

      if (anyMissing) {
        return {
          item,
          index,
          passed: false,
          missing: true,
          truncated: sampled.truncated,
          reason: 'missing',
          probability: null,
          criteria: criterionResults,
          variance: variances.length > 0 ? meanOf(variances) : 0,
          calls: sampled.calls,
        }
      }

      return {
        item,
        index,
        passed: allPassed,
        missing: false,
        truncated: sampled.truncated,
        ...(allPassed ? {} : { reason: 'below_min' as const }),
        probability: minProb,
        criteria: criterionResults,
        variance: variances.length > 0 ? meanOf(variances) : 0,
        calls: sampled.calls,
      }
    },
    opts.signal,
  )

  const kept: T[] = []
  const dropped: FilterItemResult<T>[] = []
  let calls = 0
  let truncated = false
  for (const r of results) {
    calls += r.calls
    if (r.truncated) truncated = true
    if (r.passed) kept.push(r.item)
    else dropped.push(r)
  }

  return { kept, dropped, results, truncated, calls }
}

// ---------------------------------------------------------------------------
// findBest & rank
// ---------------------------------------------------------------------------

export interface RankCriterion {
  statement: DecisionText
  /** Optional human-readable label for traces/results. */
  name?: string
  /** Relative weight in the combined score. Default `1`. */
  weight?: number
  /** Hard per-criterion minimum probability; items below this are dropped. */
  must?: number
  trueCriteria?: DecisionText
  falseCriteria?: DecisionText
}

export type RankCriterionInput = DecisionText | RankCriterion

/** Optional cheap pre-screening stage run before an expensive `represent` (e.g. image rendering). */
export interface ScreenStage<T> {
  represent?: Represent<T>
  criteria: readonly RankCriterionInput[]
  /** Minimum weighted score to advance to the full evaluation stage. Default `0.5`. */
  min?: number
  /** Optional cap on how many top screened items advance to the full stage. */
  keep?: number
  samples?: number
}

export interface RankOptions<T> extends DecideOptions {
  /** Cheap deterministic sync/async JS predicates run FIRST before `represent` or `decide`. */
  must?: readonly ((item: T, index: number) => boolean | Promise<boolean>)[]
  /** Optional cheap text/summary pre-screening stage before expensive `represent` / image criteria. */
  screen?: ScreenStage<T>
  /** Concrete criteria evaluated together in ONE batched request per surviving item. */
  criteria: readonly RankCriterionInput[]
  /** How many items to return in `ranked`. Default `1` for `findBest`, all survivors for `rank`. */
  top?: number
  /** Optional non-negative distance function for greedy MMR-style diversity selection when `top > 1`. */
  diverse?: (a: T, b: T) => number
  /** Weight given to diversity vs quality in `[0, 1]` when `diverse` is set. Default `0.5`. */
  diversityWeight?: number
  represent?: Represent<T>
}

export interface CriterionEvaluation {
  name: string
  statement: DecisionText
  weight: number
  must?: number
  probability: number | null
  variance: number
  missing: boolean
  passedMust: boolean
  samples: SampleStats
}

export interface RankedItem<T> {
  item: T
  index: number
  /** Weighted mean score in `[0, 1]`. */
  score: number
  /** Variance of the weighted score across samples. */
  variance: number
  truncated: boolean
  criteria: CriterionEvaluation[]
  calls: number
}

export interface DroppedRankItem<T> {
  item: T
  index: number
  reason: 'must_predicate' | 'screen_failed' | 'criterion_must' | 'missing'
  failedPredicate?: number
  score?: number | null
  truncated?: boolean
  criteria?: CriterionEvaluation[]
  calls: number
}

export interface RankResult<T> {
  best: RankedItem<T> | null
  ranked: RankedItem<T>[]
  dropped: DroppedRankItem<T>[]
  truncated: boolean
  calls: number
}

function normalizeRankCriteria(criteria: readonly RankCriterionInput[], fnName: string): RankCriterion[] {
  if (criteria.length === 0) {
    throw new TypeError(`${fnName}: criteria must contain at least one criterion`)
  }
  return criteria.map((entry, idx) => {
    const spec: RankCriterion =
      typeof entry === 'object' && entry !== null && !Array.isArray(entry) && 'statement' in entry
        ? (entry as RankCriterion)
        : { statement: entry as DecisionText }
    const weight = spec.weight ?? 1
    if (!Number.isFinite(weight) || weight < 0) {
      throw new RangeError(`${fnName}: criterion weight must be a finite number >= 0, got ${String(weight)}`)
    }
    return { ...spec, name: spec.name ?? `c${idx}`, weight }
  })
}

async function evaluateCriteriaBatch<T>(
  entries: readonly { item: T; index: number }[],
  specs: readonly RankCriterion[],
  represent: Represent<T> | undefined,
  opts: DecideOptions,
): Promise<({ ok: true; ranked: RankedItem<T> } | { ok: false; dropped: DroppedRankItem<T> })[]> {
  const parallel = opts.parallel ?? DEFAULT_PARALLEL
  const sharedDecide = limitDecide(opts.decide, parallel)
  const totalWeight = specs.reduce((acc, s) => acc + (s.weight ?? 1), 0)

  return mapLimit(
    entries,
    parallel,
    async ({ item, index }, _idx, innerSignal) => {
      throwIfAborted(innerSignal)
      const rep = await toRepresentation(item, index, represent)
      const questions: Record<string, NoulQuestion> = {}
      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!
        questions[`c${i}`] = {
          type: 'noul',
          instructions: spec.statement,
          ...(spec.trueCriteria !== undefined || spec.falseCriteria !== undefined
            ? {
                criteria: {
                  ...(spec.trueCriteria !== undefined ? { true: spec.trueCriteria } : {}),
                  ...(spec.falseCriteria !== undefined ? { false: spec.falseCriteria } : {}),
                },
              }
            : {}),
        }
      }

      const sampled = await askSampled(sharedDecide, requestWithOptions(rep, questions, opts), {
        ...opts,
        signal: innerSignal,
      })
      const evaluations: CriterionEvaluation[] = []
      let anyMissing = false
      let failedMust = false
      let weightedSum = 0
      let weightedVarSum = 0

      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!
        const weight = spec.weight ?? 1
        const bucket = sampled.questions[`c${i}`]!
        const vals = (bucket.valid as NoulAnswer[]).map((a) => a.noul)
        if (vals.length === 0) {
          anyMissing = true
          evaluations.push({
            name: spec.name!,
            statement: spec.statement,
            weight,
            ...(spec.must !== undefined ? { must: spec.must } : {}),
            probability: null,
            variance: 0,
            missing: true,
            passedMust: false,
            samples: bucket.stats,
          })
          continue
        }
        const prob = meanOf(vals)
        const variance = sampleVariance(vals)
        const passedMust = spec.must === undefined || prob >= spec.must
        if (!passedMust) failedMust = true
        weightedSum += prob * (totalWeight > 0 ? weight : 1)
        const normW = totalWeight > 0 ? weight / totalWeight : 1 / specs.length
        weightedVarSum += variance * normW * normW
        evaluations.push({
          name: spec.name!,
          statement: spec.statement,
          weight,
          ...(spec.must !== undefined ? { must: spec.must } : {}),
          probability: prob,
          variance,
          missing: false,
          passedMust,
          samples: bucket.stats,
        })
      }

      if (anyMissing) {
        return {
          ok: false as const,
          dropped: {
            item,
            index,
            reason: 'missing' as const,
            score: null,
            truncated: sampled.truncated,
            criteria: evaluations,
            calls: sampled.calls,
          },
        }
      }

      const score = totalWeight > 0 ? weightedSum / totalWeight : weightedSum / specs.length
      if (failedMust) {
        return {
          ok: false as const,
          dropped: {
            item,
            index,
            reason: 'criterion_must' as const,
            score,
            truncated: sampled.truncated,
            criteria: evaluations,
            calls: sampled.calls,
          },
        }
      }

      return {
        ok: true as const,
        ranked: {
          item,
          index,
          score,
          variance: weightedVarSum,
          truncated: sampled.truncated,
          criteria: evaluations,
          calls: sampled.calls,
        },
      }
    },
    opts.signal,
  )
}

function selectDiverse<T>(
  sorted: readonly RankedItem<T>[],
  limit: number,
  diverse: (a: T, b: T) => number,
  diversityWeight: number,
): RankedItem<T>[] {
  if (sorted.length <= 1 || limit <= 1) return sorted.slice(0, limit)
  const w = Math.min(1, Math.max(0, diversityWeight))

  // Compute pairwise distance scale across the pool; non-finite or negative distances sanitize to 0.
  let maxDist = 0
  const n = sorted.length
  const distMatrix: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const raw = diverse(sorted[i]!.item, sorted[j]!.item)
      const d = Number.isFinite(raw) && raw > 0 ? raw : 0
      distMatrix[i]![j] = d
      distMatrix[j]![i] = d
      if (d > maxDist) maxDist = d
    }
  }
  const scale = maxDist > 0 ? maxDist : 1

  const selectedIndices: number[] = [0]
  const remaining = new Set<number>()
  for (let i = 1; i < n; i++) remaining.add(i)

  const targetCount = Math.min(limit, n)
  while (selectedIndices.length < targetCount && remaining.size > 0) {
    let bestIdx = -1
    let bestMmr = -Infinity
    for (const candIdx of remaining) {
      let minDist = Infinity
      for (const selIdx of selectedIndices) {
        const d = distMatrix[candIdx]![selIdx]!
        if (d < minDist) minDist = d
      }
      const normDist = minDist / scale
      const cand = sorted[candIdx]!
      const mmr = (1 - w) * cand.score + w * normDist
      if (
        bestIdx === -1 ||
        mmr > bestMmr ||
        (mmr === bestMmr &&
          (cand.score > sorted[bestIdx]!.score ||
            (cand.score === sorted[bestIdx]!.score && cand.index < sorted[bestIdx]!.index)))
      ) {
        bestMmr = mmr
        bestIdx = candIdx
      }
    }
    selectedIndices.push(bestIdx)
    remaining.delete(bestIdx)
  }

  return selectedIndices.map((idx) => sorted[idx]!)
}

async function rankInternal<T>(
  items: readonly T[],
  opts: RankOptions<T>,
  defaultTop: number,
  fnName: string,
): Promise<RankResult<T>> {
  const specs = normalizeRankCriteria(opts.criteria, fnName)
  const top = opts.top ?? defaultTop
  if (top !== Infinity && (!Number.isInteger(top) || top < 1)) {
    throw new RangeError(`${fnName}: top must be a positive integer, got ${String(top)}`)
  }
  const diversityWeight = opts.diversityWeight ?? 0.5
  if (!Number.isFinite(diversityWeight) || diversityWeight < 0 || diversityWeight > 1) {
    throw new RangeError(`${fnName}: diversityWeight must be in [0, 1], got ${String(diversityWeight)}`)
  }

  throwIfAborted(opts.signal)
  const dropped: DroppedRankItem<T>[] = []
  let calls = 0

  // Stage 1: Cheap deterministic JS `must` predicates run first at zero model/render cost.
  const afterMust: { item: T; index: number }[] = []
  const mustPreds = opts.must ?? []
  for (let i = 0; i < items.length; i++) {
    throwIfAborted(opts.signal)
    const item = items[i]!
    let failedAt = -1
    for (let p = 0; p < mustPreds.length; p++) {
      const ok = await mustPreds[p]!(item, i)
      if (!ok) {
        failedAt = p
        break
      }
    }
    if (failedAt !== -1) {
      dropped.push({ item, index: i, reason: 'must_predicate', failedPredicate: failedAt, calls: 0 })
    } else {
      afterMust.push({ item, index: i })
    }
  }

  if (afterMust.length === 0) {
    return { best: null, ranked: [], dropped, truncated: false, calls: 0 }
  }

  let truncated = false
  // Stage 2 (optional): Cheap pre-screening before expensive `represent` / full criteria.
  let candidates = afterMust
  if (opts.screen) {
    const screenSpecs = normalizeRankCriteria(opts.screen.criteria, `${fnName}.screen`)
    const screenMin = opts.screen.min ?? 0.5
    const screenOpts: DecideOptions = {
      ...opts,
      ...(opts.screen.samples !== undefined ? { samples: opts.screen.samples } : {}),
    }
    const screened = await evaluateCriteriaBatch(candidates, screenSpecs, opts.screen.represent, screenOpts)
    const passedScreen: RankedItem<T>[] = []
    for (const outcome of screened) {
      if (!outcome.ok) {
        calls += outcome.dropped.calls
        if (outcome.dropped.truncated) truncated = true
        dropped.push({
          ...outcome.dropped,
          reason: outcome.dropped.reason === 'missing' ? 'missing' : 'screen_failed',
        })
      } else {
        calls += outcome.ranked.calls
        if (outcome.ranked.truncated) truncated = true
        if (outcome.ranked.score < screenMin) {
          dropped.push({
            item: outcome.ranked.item,
            index: outcome.ranked.index,
            reason: 'screen_failed',
            score: outcome.ranked.score,
            truncated: outcome.ranked.truncated,
            criteria: outcome.ranked.criteria,
            calls: outcome.ranked.calls,
          })
        } else {
          passedScreen.push(outcome.ranked)
        }
      }
    }
    passedScreen.sort((a, b) => b.score - a.score || a.index - b.index)
    if (opts.screen.keep !== undefined && passedScreen.length > opts.screen.keep) {
      const cut = passedScreen.slice(opts.screen.keep)
      for (const c of cut) {
        dropped.push({
          item: c.item,
          index: c.index,
          reason: 'screen_failed',
          score: c.score,
          truncated: c.truncated,
          criteria: c.criteria,
          calls: c.calls,
        })
      }
      candidates = passedScreen.slice(0, opts.screen.keep).map((r) => ({ item: r.item, index: r.index }))
    } else {
      candidates = passedScreen.map((r) => ({ item: r.item, index: r.index }))
    }
  }

  if (candidates.length === 0) {
    return { best: null, ranked: [], dropped, truncated, calls }
  }

  // Stage 3: Full criteria evaluation in one batched request per surviving candidate.
  const evaluated = await evaluateCriteriaBatch(candidates, specs, opts.represent, opts)
  const survivors: RankedItem<T>[] = []
  for (const outcome of evaluated) {
    if (!outcome.ok) {
      calls += outcome.dropped.calls
      if (outcome.dropped.truncated) truncated = true
      dropped.push(outcome.dropped)
    } else {
      calls += outcome.ranked.calls
      if (outcome.ranked.truncated) truncated = true
      survivors.push(outcome.ranked)
    }
  }

  survivors.sort((a, b) => b.score - a.score || a.index - b.index)
  const limit = top === Infinity ? survivors.length : Math.min(top, survivors.length)
  const ranked =
    opts.diverse && limit > 1
      ? selectDiverse(survivors, limit, opts.diverse, diversityWeight)
      : survivors.slice(0, limit)

  return {
    best: ranked[0] ?? null,
    ranked,
    dropped,
    truncated,
    calls,
  }
}

/**
 * Finds the best candidate (or top-K diverse candidates when `top > 1` and `diverse` is supplied).
 * Runs cheap JS `must` predicates first, optional `screen` stage next, then batched criteria.
 */
export function findBest<T>(items: readonly T[], opts: RankOptions<T>): Promise<RankResult<T>> {
  return rankInternal(items, opts, 1, 'findBest')
}

/**
 * Ranks all passing candidates from best to worst using explicit criteria.
 * Runs cheap JS `must` predicates first, optional `screen` stage next, then batched criteria.
 */
export function rank<T>(items: readonly T[], opts: RankOptions<T>): Promise<RankResult<T>> {
  return rankInternal(items, opts, Infinity, 'rank')
}

// ---------------------------------------------------------------------------
// route
// ---------------------------------------------------------------------------

export interface RouteMatchInfo<K extends string> {
  choice: K
  probability: number | null
  probabilities: Record<K, number> | null
}

export interface RouteFallbackInfo<K extends string> {
  topChoice: K
  probability: number | null
  probabilities: Record<K, number> | null
}

export interface RouteCase<T, K extends string = string, R = unknown> {
  description: DecisionText
  handle?: (item: T, info: RouteMatchInfo<K>) => R | Promise<R>
}

export type RouteCases<T, K extends string = string, R = unknown> = Record<K, DecisionText | RouteCase<T, K, R>>

export interface RouteOptions<T, K extends string = string, R = unknown> extends DecideOptions {
  instructions?: DecisionText
  /** Minimum probability required to take a case; below this, falls back to `other` (or `choice: null`). Default `0`. */
  minConfidence?: number
  other?: (item: T, info: RouteFallbackInfo<K>) => R | Promise<R>
  represent?: Represent<T>
}

export interface RouteResult<K extends string = string, R = unknown> {
  /** Matched label, or `null` when below `minConfidence` or when missing/refused. */
  choice: K | null
  /** Highest-probability label even when below `minConfidence`, or `null` when missing. */
  topChoice: K | null
  matched: boolean
  /** True when the model answered, but top probability was below `minConfidence` (or unverified when `minConfidence > 0`). */
  fallback: boolean
  /** True when all samples were refused or malformed. */
  missing: boolean
  truncated: boolean
  probability: number | null
  probabilities: Record<K, number> | null
  variance: number
  result: R | undefined
  samples: SampleStats
  calls: number
}

/**
 * Semantic `switch` over named cases with explicit plain-English descriptions.
 * Supports `minConfidence` fallback (`other`) and optional per-case `handle` callbacks.
 */
export async function route<T, K extends string, R = unknown>(
  item: T,
  cases: RouteCases<T, K, R>,
  opts: RouteOptions<T, K, R>,
): Promise<RouteResult<K, R>> {
  const keys = Object.keys(cases) as K[]
  if (keys.length === 0) {
    throw new TypeError('route: cases must contain at least one branch')
  }
  const minConfidence = opts.minConfidence ?? 0
  const criteria = {} as Record<K, DecisionText>
  const handlers: Partial<Record<K, (item: T, info: RouteMatchInfo<K>) => R | Promise<R>>> = {}

  for (const k of keys) {
    const entry = cases[k]
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry) && 'description' in entry) {
      const routeCase = entry as RouteCase<T, K, R>
      criteria[k] = routeCase.description
      if (routeCase.handle) handlers[k] = routeCase.handle
    } else {
      criteria[k] = entry as DecisionText
    }
  }

  const rep = await toRepresentation(item, 0, opts.represent)
  const classified = await classify(rep, criteria, {
    ...opts,
    instructions: opts.instructions ?? 'Choose the route that best matches.',
  })

  if (classified.missing || classified.choice === null) {
    return {
      choice: null,
      topChoice: null,
      matched: false,
      fallback: false,
      missing: true,
      truncated: classified.truncated,
      probability: null,
      probabilities: null,
      variance: 0,
      result: undefined,
      samples: classified.samples,
      calls: classified.calls,
    }
  }

  // If minConfidence > 0 and the backend omitted probabilities/confidence, fall back instead of assuming 1.0 certainty.
  if (minConfidence > 0 && (classified.probability === null || classified.probability < minConfidence)) {
    const result = opts.other
      ? await opts.other(item, {
          topChoice: classified.choice,
          probability: classified.probability,
          probabilities: classified.probabilities,
        })
      : undefined
    return {
      choice: null,
      topChoice: classified.choice,
      matched: false,
      fallback: true,
      missing: false,
      truncated: classified.truncated,
      probability: classified.probability,
      probabilities: classified.probabilities,
      variance: classified.variance,
      result,
      samples: classified.samples,
      calls: classified.calls,
    }
  }

  const handler = handlers[classified.choice]
  const result = handler
    ? await handler(item, {
        choice: classified.choice,
        probability: classified.probability,
        probabilities: classified.probabilities,
      })
    : undefined

  return {
    choice: classified.choice,
    topChoice: classified.choice,
    matched: true,
    fallback: false,
    missing: false,
    truncated: classified.truncated,
    probability: classified.probability,
    probabilities: classified.probabilities,
    variance: classified.variance,
    result,
    samples: classified.samples,
    calls: classified.calls,
  }
}

// ---------------------------------------------------------------------------
// tournament
// ---------------------------------------------------------------------------

export interface TournamentOptions<T> extends DecideOptions {
  /** Ask both `(A, B)` and `(B, A)` and average probabilities to cancel first-option bias. Default `true`. */
  swap?: boolean
  /**
   * Whether to keep a pairwise comparison whose input was truncated by the model.
   * Default `false`: truncating `{ A, B }` cuts off Option B and invalidates the comparison.
   */
  allowTruncated?: boolean
  represent?: Represent<T>
}

export interface TournamentPairResult {
  i: number
  j: number
  /** Mean probability that item `i` beats item `j`, or `null` when missing. */
  pI: number | null
  /** Mean probability that item `j` beats item `i`, or `null` when missing. */
  pJ: number | null
  /** `|P(i | (i, j)) - P(i | (j, i))|` when `swap: true`, measuring raw position bias. */
  orderBias: number | null
  missing: boolean
  truncated: boolean
  calls: number
}

export interface TournamentEntry<T> {
  item: T
  index: number
  /** Average win probability against all compared opponents, or `null` if every pair was missing. */
  winRate: number | null
  /** Count of opponents beaten (`p > 0.5`). */
  wins: number
  comparisons: number
  missingComparisons: number
}

export interface TournamentResult<T> {
  winner: TournamentEntry<T> | null
  ranked: TournamentEntry<T>[]
  /** `matrix[i][j]` is the probability item `i` beats item `j` (`0.5` on diagonal, `null` if missing). */
  matrix: (number | null)[][]
  pairs: TournamentPairResult[]
  /** `ranked[0].winRate - ranked[1].winRate` (`1` for a single item, `0` when empty or missing). */
  margin: number
  missingPairs: number
  truncated: boolean
  calls: number
}

function buildPairRepresentation(a: Representation, b: Representation): Representation {
  const assets: Record<string, DecisionAsset> = {}
  const aAssetNames: string[] = []
  const bAssetNames: string[] = []

  if (a.assets) {
    for (const [k, v] of Object.entries(a.assets)) {
      const key = `a_${k}`
      assets[key] = v
      aAssetNames.push(key)
    }
  }
  if (b.assets) {
    for (const [k, v] of Object.entries(b.assets)) {
      const key = `b_${k}`
      assets[key] = v
      bAssetNames.push(key)
    }
  }

  const hasAssets = aAssetNames.length > 0 || bAssetNames.length > 0
  const state: DecisionText = hasAssets
    ? {
        A: { content: a.state, ...(aAssetNames.length > 0 ? { assets: aAssetNames } : {}) },
        B: { content: b.state, ...(bAssetNames.length > 0 ? { assets: bAssetNames } : {}) },
      }
    : { A: a.state, B: b.state }

  return hasAssets ? { state, assets } : { state }
}

/**
 * Pairwise A/B tournament over a shortlist with both-ways order-bias cancellation (`swap: true` by default).
 * Asking `(A, B)` and `(B, A)` and averaging cancels systematic first-option bias.
 */
export async function tournament<T>(
  items: readonly T[],
  prompt: DecisionText,
  opts: TournamentOptions<T>,
): Promise<TournamentResult<T>> {
  const swap = opts.swap ?? true
  const allowTruncated = opts.allowTruncated ?? false
  const parallel = opts.parallel ?? DEFAULT_PARALLEL
  const sharedDecide = limitDecide(opts.decide, parallel)
  const n = items.length

  throwIfAborted(opts.signal)
  if (n === 0) {
    return { winner: null, ranked: [], matrix: [], pairs: [], margin: 0, missingPairs: 0, truncated: false, calls: 0 }
  }
  if (n === 1) {
    const only: TournamentEntry<T> = {
      item: items[0]!,
      index: 0,
      winRate: 1,
      wins: 0,
      comparisons: 0,
      missingComparisons: 0,
    }
    return {
      winner: only,
      ranked: [only],
      matrix: [[0.5]],
      pairs: [],
      margin: 1,
      missingPairs: 0,
      truncated: false,
      calls: 0,
    }
  }

  // Represent each item once so expensive rendering is never repeated per opponent.
  const reps = await mapLimit(items, parallel, (item, idx) => toRepresentation(item, idx, opts.represent), opts.signal)

  interface DirectionTask {
    pairIdx: number
    first: number
    second: number
    forward: boolean
  }

  const pairDefs: { i: number; j: number }[] = []
  const tasks: DirectionTask[] = []
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const pairIdx = pairDefs.length
      pairDefs.push({ i, j })
      tasks.push({ pairIdx, first: i, second: j, forward: true })
      if (swap) tasks.push({ pairIdx, first: j, second: i, forward: false })
    }
  }

  const question: ChoiceQuestion = {
    type: 'choice',
    instructions: prompt,
    criteria: {
      A: 'Option A is better.',
      B: 'Option B is better.',
    },
  }

  interface DirectionOutcome {
    pairIdx: number
    forward: boolean
    pA: number | null
    pB: number | null
    truncated: boolean
    calls: number
  }

  const probPairOf = (ans: ChoiceAnswer<'A' | 'B'>): { pA: number; pB: number } => {
    if (ans.probabilities !== undefined) {
      return { pA: ans.probabilities.A ?? 0, pB: ans.probabilities.B ?? 0 }
    }
    if (typeof ans.confidence === 'number' && Number.isFinite(ans.confidence)) {
      const pA = ans.choice === 'A' ? ans.confidence : 1 - ans.confidence
      return { pA, pB: 1 - pA }
    }
    return ans.choice === 'A' ? { pA: 1, pB: 0 } : { pA: 0, pB: 1 }
  }

  const outcomes = await mapLimit(
    tasks,
    parallel,
    async (task, _idx, innerSignal): Promise<DirectionOutcome> => {
      throwIfAborted(innerSignal)
      const pairRep = buildPairRepresentation(reps[task.first]!, reps[task.second]!)
      const sampled = await askSampled(sharedDecide, requestWithOptions(pairRep, { q: question }, opts), {
        ...opts,
        signal: innerSignal,
      })
      const answers = sampled.questions.q.valid as ChoiceAnswer<'A' | 'B'>[]
      if (answers.length === 0 || (sampled.truncated && !allowTruncated)) {
        return {
          pairIdx: task.pairIdx,
          forward: task.forward,
          pA: null,
          pB: null,
          truncated: sampled.truncated,
          calls: sampled.calls,
        }
      }
      const pairProbs = answers.map(probPairOf)
      const pA = meanOf(pairProbs.map((x) => x.pA))
      const pB = meanOf(pairProbs.map((x) => x.pB))
      return {
        pairIdx: task.pairIdx,
        forward: task.forward,
        pA,
        pB,
        truncated: sampled.truncated,
        calls: sampled.calls,
      }
    },
    opts.signal,
  )

  const byPair: { fwd?: DirectionOutcome; rev?: DirectionOutcome }[] = pairDefs.map(() => ({}))
  let calls = 0
  let anyTruncated = false
  for (const out of outcomes) {
    calls += out.calls
    if (out.truncated) anyTruncated = true
    if (out.forward) byPair[out.pairIdx]!.fwd = out
    else byPair[out.pairIdx]!.rev = out
  }

  const matrix: (number | null)[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0.5 : null)),
  )
  const pairs: TournamentPairResult[] = []
  let missingPairs = 0

  for (let p = 0; p < pairDefs.length; p++) {
    const { i, j } = pairDefs[p]!
    const { fwd, rev } = byPair[p]!
    const pairCalls = (fwd?.calls ?? 0) + (rev?.calls ?? 0)
    const pairTruncated = Boolean(fwd?.truncated || rev?.truncated)

    if (swap) {
      if (!fwd || !rev || fwd.pA === null || fwd.pB === null || rev.pA === null || rev.pB === null) {
        missingPairs++
        pairs.push({
          i,
          j,
          pI: null,
          pJ: null,
          orderBias: null,
          missing: true,
          truncated: pairTruncated,
          calls: pairCalls,
        })
        continue
      }
      // In fwd = (i, j): A is i, B is j. In rev = (j, i): A is j, B is i.
      const pI = (fwd.pA + rev.pB) / 2
      const pJ = (fwd.pB + rev.pA) / 2
      const orderBias = Math.abs(fwd.pA - rev.pB)
      matrix[i]![j] = pI
      matrix[j]![i] = pJ
      pairs.push({ i, j, pI, pJ, orderBias, missing: false, truncated: pairTruncated, calls: pairCalls })
    } else {
      if (!fwd || fwd.pA === null || fwd.pB === null) {
        missingPairs++
        pairs.push({
          i,
          j,
          pI: null,
          pJ: null,
          orderBias: null,
          missing: true,
          truncated: pairTruncated,
          calls: pairCalls,
        })
        continue
      }
      matrix[i]![j] = fwd.pA
      matrix[j]![i] = fwd.pB
      pairs.push({
        i,
        j,
        pI: fwd.pA,
        pJ: fwd.pB,
        orderBias: null,
        missing: false,
        truncated: pairTruncated,
        calls: pairCalls,
      })
    }
  }

  const ranked: TournamentEntry<T>[] = items.map((item, i) => {
    let sum = 0
    let count = 0
    let wins = 0
    let missingCount = 0
    for (let j = 0; j < n; j++) {
      if (i === j) continue
      const p = matrix[i]![j]
      if (p === null || p === undefined) {
        missingCount++
      } else {
        sum += p
        count++
        if (p > 0.5) wins++
      }
    }
    return {
      item,
      index: i,
      winRate: count > 0 ? sum / count : null,
      wins,
      comparisons: count,
      missingComparisons: missingCount,
    }
  })

  ranked.sort((a, b) => {
    if (a.winRate === null && b.winRate === null) return a.index - b.index
    if (a.winRate === null) return 1
    if (b.winRate === null) return -1
    return b.winRate - a.winRate || b.wins - a.wins || a.index - b.index
  })

  const first = ranked[0]
  const second = ranked[1]
  const margin =
    first && second && first.winRate !== null && second.winRate !== null ? first.winRate - second.winRate : 0

  return {
    winner: first && first.winRate !== null ? first : null,
    ranked,
    matrix,
    pairs,
    margin,
    missingPairs,
    truncated: anyTruncated,
    calls,
  }
}

// ---------------------------------------------------------------------------
// improve
// ---------------------------------------------------------------------------

export interface DefectCriterion {
  statement: DecisionText
  trueCriteria?: DecisionText
  falseCriteria?: DecisionText
}

export type DefectSpec = Record<string, DecisionText | DefectCriterion>

export interface DiagnoseContext {
  decide: Decide
  samples: number
  signal?: AbortSignal
}

export interface CustomDiagnosis {
  defects: Record<string, number | null>
  variance?: Record<string, number>
  calls?: number
}

export type DiagnoseFn<T> = (
  item: T,
  ctx: DiagnoseContext,
) => CustomDiagnosis | Record<string, number | null> | Promise<CustomDiagnosis | Record<string, number | null>>

export interface ImproveDiagnosis {
  step: number
  worst: { name: string; probability: number }
  defects: Record<string, number>
  variance: Record<string, number>
  history: readonly ImproveStep<unknown>[]
}

export type CheckOutcome = boolean | { ok: boolean; reason?: string }

export interface ImproveOptions<T> extends DecideOptions {
  /** Named defect statements (high probability = defect present) or a custom diagnosis function. */
  diagnose: DefectSpec | DiagnoseFn<T>
  /** Proposes a repaired candidate given the current item and worst defect; return `null`/`undefined` to stop. */
  mutate: (current: T, diagnosis: ImproveDiagnosis) => T | null | undefined | Promise<T | null | undefined>
  /** Cheap deterministic hard check run on each proposed mutation BEFORE calling `decide`. */
  check?: (candidate: T, step: number) => CheckOutcome | Promise<CheckOutcome>
  /** Minimum drop in the targeted defect required to accept (must exceed jitter). Default `0.08`. */
  minDrop?: number
  /**
   * Maximum allowed rise in any non-target defect.
   * Defaults to `(drop) => drop * 0.5` (relaxed proportional to the achieved drop).
   */
  maxDefectRise?: number | ((drop: number) => number)
  /** Stop early once the worst defect is at or below this probability. Default `0.15`. */
  target?: number
  /** Maximum number of repair steps. Default `5`. */
  maxSteps?: number
  /** Default `3` for `improve` so ~0.04 jitter averages down before accept/reject decisions. */
  samples?: number
  /** Minimum valid samples per defect required to trust a measurement. Default `Math.ceil(samples / 2)`. */
  minValidSamples?: number
  represent?: Represent<T>
}

export type ImproveStepReason =
  | 'accepted'
  | 'no_mutation'
  | 'check_failed'
  | 'missing'
  | 'insufficient_drop'
  | 'regression'

export interface ImproveStep<T> {
  step: number
  targetDefect: string
  before: Record<string, number>
  after: Record<string, number> | null
  drop: number | null
  maxRise: number | null
  allowedRise: number | null
  accepted: boolean
  reason: ImproveStepReason
  checkReason?: string
  candidate?: T
  truncated?: boolean
  validSamples?: Record<string, number>
  calls: number
}

export interface ImproveResult<T> {
  value: T
  initialDefects: Record<string, number> | null
  finalDefects: Record<string, number> | null
  acceptedSteps: number
  steps: number
  stoppedReason: 'converged' | 'max_steps' | 'no_mutation' | 'initial_missing'
  truncated: boolean
  trace: ImproveStep<T>[]
  calls: number
}

interface EvaluatedDefects {
  missing: boolean
  truncated: boolean
  defects: Record<string, number> | null
  variance: Record<string, number>
  validSamples: Record<string, number>
  calls: number
}

async function runDiagnose<T>(
  item: T,
  stepIndex: number,
  opts: ImproveOptions<T>,
  sharedDecide: Decide,
  samples: number,
  minValidSamples: number,
): Promise<EvaluatedDefects> {
  throwIfAborted(opts.signal)
  if (typeof opts.diagnose === 'function') {
    const raw = await opts.diagnose(item, { decide: sharedDecide, samples, signal: opts.signal })
    const isStructured =
      typeof raw === 'object' &&
      raw !== null &&
      'defects' in raw &&
      typeof (raw as CustomDiagnosis).defects === 'object' &&
      (raw as CustomDiagnosis).defects !== null
    const map = isStructured ? (raw as CustomDiagnosis).defects : (raw as Record<string, number | null>)
    const calls = isStructured ? ((raw as CustomDiagnosis).calls ?? 0) : 0
    const variance = isStructured ? ((raw as CustomDiagnosis).variance ?? {}) : {}
    const names = Object.keys(map)
    const defects: Record<string, number> = {}
    const validSamples: Record<string, number> = {}
    for (const name of names) {
      const p = map[name]
      if (p === null || typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) {
        return { missing: true, truncated: false, defects: null, variance, validSamples, calls }
      }
      defects[name] = p
      validSamples[name] = samples
    }
    return { missing: false, truncated: false, defects, variance, validSamples, calls }
  }

  const entries = Object.entries(opts.diagnose)
  if (entries.length === 0) {
    throw new TypeError('improve: diagnose must specify at least one defect statement')
  }
  const rep = await toRepresentation(item, stepIndex, opts.represent)
  const questions: Record<string, NoulQuestion> = {}
  const keyToName: Record<string, string> = {}
  for (let i = 0; i < entries.length; i++) {
    const [name, spec] = entries[i]!
    const qKey = `d${i}`
    keyToName[qKey] = name
    if (typeof spec === 'object' && spec !== null && !Array.isArray(spec) && 'statement' in spec) {
      const crit = spec as DefectCriterion
      questions[qKey] = {
        type: 'noul',
        instructions: crit.statement,
        ...(crit.trueCriteria !== undefined || crit.falseCriteria !== undefined
          ? {
              criteria: {
                ...(crit.trueCriteria !== undefined ? { true: crit.trueCriteria } : {}),
                ...(crit.falseCriteria !== undefined ? { false: crit.falseCriteria } : {}),
              },
            }
          : {}),
      }
    } else {
      questions[qKey] = { type: 'noul', instructions: spec as DecisionText }
    }
  }

  const sampled = await askSampled(sharedDecide, requestWithOptions(rep, questions, opts), { ...opts, samples })
  const defects: Record<string, number> = {}
  const variance: Record<string, number> = {}
  const validSamples: Record<string, number> = {}
  let anyMissing = false

  for (const [qKey, name] of Object.entries(keyToName)) {
    const bucket = sampled.questions[qKey]!
    const vals = (bucket.valid as NoulAnswer[]).map((a) => a.noul)
    validSamples[name] = vals.length
    if (vals.length < minValidSamples) {
      anyMissing = true
      variance[name] = 0
    } else {
      defects[name] = meanOf(vals)
      variance[name] = sampleVariance(vals)
    }
  }

  return {
    missing: anyMissing,
    truncated: sampled.truncated,
    defects: anyMissing ? null : defects,
    variance,
    validSamples,
    calls: sampled.calls,
  }
}

function worstDefectOf(defects: Record<string, number>): { name: string; probability: number } | null {
  const entries = Object.entries(defects)
  if (entries.length === 0) return null
  let bestName = entries[0]![0]
  let bestProb = entries[0]![1]
  for (let i = 1; i < entries.length; i++) {
    const [name, prob] = entries[i]!
    if (prob > bestProb) {
      bestName = name
      bestProb = prob
    }
  }
  return { name: bestName, probability: bestProb }
}

/**
 * Noise-aware critique-guided local repair loop.
 * Defaults to `samples: 3`, `minDrop: 0.08`, `minValidSamples: ceil(samples / 2)`, and proportional
 * `maxDefectRise` so ~0.04 stochastic jitter never masquerades as a real improvement, and refused
 * evaluations are never mistaken for `0.0` defect.
 */
export async function improve<T>(initial: T, opts: ImproveOptions<T>): Promise<ImproveResult<T>> {
  const samples = opts.samples ?? 3
  const minValidSamples = opts.minValidSamples ?? Math.ceil(samples / 2)
  const minDrop = opts.minDrop ?? 0.08
  const target = opts.target ?? 0.15
  const maxSteps = opts.maxSteps ?? 5
  const parallel = opts.parallel ?? DEFAULT_PARALLEL
  const sharedDecide = limitDecide(opts.decide, parallel)
  const riseLimit =
    typeof opts.maxDefectRise === 'function'
      ? opts.maxDefectRise
      : typeof opts.maxDefectRise === 'number'
        ? () => opts.maxDefectRise as number
        : (drop: number) => drop * 0.5

  if (!Number.isInteger(minValidSamples) || minValidSamples < 1 || minValidSamples > samples) {
    throw new RangeError(
      `improve: minValidSamples must be an integer in [1, samples (${samples})], got ${String(minValidSamples)}`,
    )
  }
  if (!Number.isFinite(minDrop) || minDrop < 0 || minDrop > 1) {
    throw new RangeError(`improve: minDrop must be in [0, 1], got ${String(minDrop)}`)
  }
  if (!Number.isInteger(maxSteps) || maxSteps < 0) {
    throw new RangeError(`improve: maxSteps must be a non-negative integer, got ${String(maxSteps)}`)
  }

  let calls = 0
  let truncated = false
  const initialEval = await runDiagnose(initial, 0, opts, sharedDecide, samples, minValidSamples)
  calls += initialEval.calls
  if (initialEval.truncated) truncated = true
  if (initialEval.missing || !initialEval.defects) {
    return {
      value: initial,
      initialDefects: null,
      finalDefects: null,
      acceptedSteps: 0,
      steps: 0,
      stoppedReason: 'initial_missing',
      truncated,
      trace: [],
      calls,
    }
  }

  let current = initial
  let currentDefects = initialEval.defects
  let currentVariance = initialEval.variance
  const initialDefects = { ...currentDefects }
  const trace: ImproveStep<T>[] = []
  let acceptedSteps = 0

  for (let step = 1; step <= maxSteps; step++) {
    throwIfAborted(opts.signal)
    const worst = worstDefectOf(currentDefects)
    if (!worst || worst.probability <= target) {
      return {
        value: current,
        initialDefects,
        finalDefects: { ...currentDefects },
        acceptedSteps,
        steps: trace.length,
        stoppedReason: 'converged',
        truncated,
        trace,
        calls,
      }
    }

    const candidate = await opts.mutate(current, {
      step,
      worst,
      defects: { ...currentDefects },
      variance: { ...currentVariance },
      history: trace as readonly ImproveStep<unknown>[],
    })

    if (candidate === null || candidate === undefined) {
      trace.push({
        step,
        targetDefect: worst.name,
        before: { ...currentDefects },
        after: null,
        drop: null,
        maxRise: null,
        allowedRise: null,
        accepted: false,
        reason: 'no_mutation',
        calls: 0,
      })
      return {
        value: current,
        initialDefects,
        finalDefects: { ...currentDefects },
        acceptedSteps,
        steps: trace.length,
        stoppedReason: 'no_mutation',
        truncated,
        trace,
        calls,
      }
    }

    if (opts.check) {
      const checked = await opts.check(candidate, step)
      const ok = typeof checked === 'boolean' ? checked : checked.ok
      if (!ok) {
        trace.push({
          step,
          targetDefect: worst.name,
          before: { ...currentDefects },
          after: null,
          drop: null,
          maxRise: null,
          allowedRise: null,
          accepted: false,
          reason: 'check_failed',
          ...(typeof checked === 'object' && checked.reason !== undefined ? { checkReason: checked.reason } : {}),
          candidate,
          calls: 0,
        })
        continue
      }
    }

    const candEval = await runDiagnose(candidate, step, opts, sharedDecide, samples, minValidSamples)
    calls += candEval.calls
    if (candEval.truncated) truncated = true

    if (candEval.missing || !candEval.defects) {
      trace.push({
        step,
        targetDefect: worst.name,
        before: { ...currentDefects },
        after: null,
        drop: null,
        maxRise: null,
        allowedRise: null,
        accepted: false,
        reason: 'missing',
        candidate,
        truncated: candEval.truncated,
        validSamples: candEval.validSamples,
        calls: candEval.calls,
      })
      continue
    }

    const beforeDefects = { ...currentDefects }
    const afterDefects = candEval.defects

    // Compare across the union of defect keys so newly introduced defects are caught as regressions,
    // and resolved defects omitted by a sparse custom diagnose count as 0.
    const allDefectNames = new Set([...Object.keys(beforeDefects), ...Object.keys(afterDefects)])
    const beforeTarget = beforeDefects[worst.name] ?? 0
    const afterTarget = afterDefects[worst.name] ?? 0
    const drop = beforeTarget - afterTarget
    let maxRise = 0
    for (const name of allDefectNames) {
      if (name === worst.name) continue
      const rise = (afterDefects[name] ?? 0) - (beforeDefects[name] ?? 0)
      if (rise > maxRise) maxRise = rise
    }
    const allowedRise = Math.max(0, riseLimit(Math.max(0, drop)))

    if (drop < minDrop) {
      trace.push({
        step,
        targetDefect: worst.name,
        before: beforeDefects,
        after: { ...afterDefects },
        drop,
        maxRise,
        allowedRise,
        accepted: false,
        reason: 'insufficient_drop',
        candidate,
        truncated: candEval.truncated,
        validSamples: candEval.validSamples,
        calls: candEval.calls,
      })
      continue
    }

    if (maxRise > allowedRise) {
      trace.push({
        step,
        targetDefect: worst.name,
        before: beforeDefects,
        after: { ...afterDefects },
        drop,
        maxRise,
        allowedRise,
        accepted: false,
        reason: 'regression',
        candidate,
        truncated: candEval.truncated,
        validSamples: candEval.validSamples,
        calls: candEval.calls,
      })
      continue
    }

    current = candidate
    currentDefects = afterDefects
    currentVariance = candEval.variance
    acceptedSteps++
    trace.push({
      step,
      targetDefect: worst.name,
      before: beforeDefects,
      after: { ...afterDefects },
      drop,
      maxRise,
      allowedRise,
      accepted: true,
      reason: 'accepted',
      candidate,
      truncated: candEval.truncated,
      validSamples: candEval.validSamples,
      calls: candEval.calls,
    })
  }

  const finalWorst = worstDefectOf(currentDefects)
  return {
    value: current,
    initialDefects,
    finalDefects: { ...currentDefects },
    acceptedSteps,
    steps: trace.length,
    stoppedReason: !finalWorst || finalWorst.probability <= target ? 'converged' : 'max_steps',
    truncated,
    trace,
    calls,
  }
}

// ---------------------------------------------------------------------------
// decider (bound convenience wrapper)
// ---------------------------------------------------------------------------

export type BoundDefaults = Omit<DecideOptions, 'decide'>

type OmitDecide<O> = Omit<O, 'decide'> & { decide?: Decide }

export interface Decider {
  readonly decide: Decide
  readonly defaults: BoundDefaults
  yesNo(item: Item, statement: DecisionText, opts?: OmitDecide<YesNoOptions>): ReturnType<typeof yesNo>
  classify<K extends string>(
    item: Item,
    options: Record<K, DecisionText | null>,
    opts?: OmitDecide<ClassifyOptions>,
  ): ReturnType<typeof classify<K>>
  multiClassify<K extends string>(
    item: Item,
    options: Record<K, DecisionText | null>,
    opts?: OmitDecide<MultiClassifyOptions>,
  ): ReturnType<typeof multiClassify<K>>
  rate(item: Item, levels: readonly DecisionText[], opts?: OmitDecide<RateOptions>): ReturnType<typeof rate>
  locate(item: Item, target: DecisionText, opts?: OmitDecide<DecideOptions>): ReturnType<typeof locate>
  extract<K extends ExtractKind>(
    item: Item,
    spec: ExtractSpec<K>,
    opts?: OmitDecide<DecideOptions>,
  ): ReturnType<typeof extract<K>>
  estimate(item: Item, spec: ForecastSpec, opts?: OmitDecide<DecideOptions>): Promise<ForecastResult>
  estimate(item: Item, spec: EstimateSpec, opts?: OmitDecide<DecideOptions>): Promise<EstimateResult>
  filter<T>(
    items: readonly T[],
    criteria: FilterCriteriaInput,
    opts?: OmitDecide<FilterOptions<T>>,
  ): Promise<FilterResult<T>>
  findBest<T>(items: readonly T[], opts: OmitDecide<RankOptions<T>>): Promise<RankResult<T>>
  rank<T>(items: readonly T[], opts: OmitDecide<RankOptions<T>>): Promise<RankResult<T>>
  route<T, K extends string, R = unknown>(
    item: T,
    cases: RouteCases<T, K, R>,
    opts?: OmitDecide<RouteOptions<T, K, R>>,
  ): Promise<RouteResult<K, R>>
  tournament<T>(
    items: readonly T[],
    prompt: DecisionText,
    opts?: OmitDecide<TournamentOptions<T>>,
  ): Promise<TournamentResult<T>>
  improve<T>(initial: T, opts: OmitDecide<ImproveOptions<T>>): Promise<ImproveResult<T>>
}

/**
 * Binds a `Decide` transport and optional defaults (`model`, `samples`, `parallel`, `retries`, `provider`)
 * so every primitive and combinator can be called without repeating `{ decide }`.
 */
export function decider(decide: Decide, defaults: BoundDefaults = {}): Decider {
  const merge = <O extends DecideOptions>(opts?: OmitDecide<O>): O => {
    const merged: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(defaults)) {
      if (v !== undefined) merged[k] = v
    }
    merged.decide = decide
    if (opts) {
      for (const [k, v] of Object.entries(opts)) {
        if (v !== undefined) merged[k] = v
      }
    }
    return merged as unknown as O
  }

  function boundEstimate(item: Item, spec: ForecastSpec, opts?: OmitDecide<DecideOptions>): Promise<ForecastResult>
  function boundEstimate(item: Item, spec: EstimateSpec, opts?: OmitDecide<DecideOptions>): Promise<EstimateResult>
  function boundEstimate(
    item: Item,
    spec: EstimateSpec | ForecastSpec,
    opts?: OmitDecide<DecideOptions>,
  ): Promise<EstimateResult | ForecastResult> {
    if ('horizon' in spec && spec.horizon !== undefined) return estimate(item, spec, merge(opts))
    return estimate(item, spec, merge(opts))
  }

  return {
    decide,
    defaults,
    yesNo: (item, statement, opts) => yesNo(item, statement, merge(opts)),
    classify: (item, options, opts) => classify(item, options, merge(opts)),
    multiClassify: (item, options, opts) => multiClassify(item, options, merge(opts)),
    rate: (item, levels, opts) => rate(item, levels, merge(opts)),
    locate: (item, target, opts) => locate(item, target, merge(opts)),
    extract: (item, spec, opts) => extract(item, spec, merge(opts)),
    estimate: boundEstimate,
    filter: (items, criteria, opts) => filter(items, criteria, merge(opts)),
    findBest: (items, opts) => findBest(items, merge(opts)),
    rank: (items, opts) => rank(items, merge(opts)),
    route: (item, cases, opts) => route(item, cases, merge(opts)),
    tournament: (items, prompt, opts) => tournament(items, prompt, merge(opts)),
    improve: (initial, opts) => improve(initial, merge(opts)),
  }
}
