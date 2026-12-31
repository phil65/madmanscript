/**
 * Core sampling, concurrency, validation, asset encoding, and low-level typed primitives.
 * Browser-safe: zero Node/Bun APIs, zero network calls.
 */
import type {
  BoxAnswer,
  BoxQuestion,
  ChoiceAnswer,
  ChoiceQuestion,
  Decide,
  DecideOptions,
  DecisionAnswer,
  DecisionAsset,
  DecisionDistribution,
  DecisionQuestion,
  DecisionQuestions,
  DecisionRequest,
  DecisionText,
  EstimateAnswer,
  EstimateQuestion,
  ExtractAnswer,
  ExtractNumberQuestion,
  ExtractQuestion,
  ForecastAnswer,
  ForecastQuestion,
  ForecastSettings,
  Item,
  MultiChoiceAnswer,
  MultiChoiceQuestion,
  MultiExtractAnswer,
  MultiExtractNumberQuestion,
  MultiExtractQuestion,
  NoulAnswer,
  NoulQuestion,
  Represent,
  Representation,
  SampleStats,
  ScoreAnswer,
  ScoreQuestion,
} from './types.js'

export const DEFAULT_PARALLEL = 8

const PROB_SUM_TOLERANCE = 0.05
const SCORE_EPSILON = 1e-6

const ASSET_FORMATS = new Set<DecisionAsset['format']>(['png', 'jpg', 'jpeg', 'webp', 'pdf'])

const MIME_TO_FORMAT: Record<string, DecisionAsset['format']> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isProb(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason
  return Object.assign(new Error(typeof signal?.reason === 'string' ? signal.reason : 'Aborted'), {
    name: 'AbortError',
  })
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal)
}

function positiveInt(value: number | undefined, fallback: number, name: string): number {
  const n = value ?? fallback
  if (!Number.isInteger(n) || n < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${String(n)}`)
  }
  return n
}

function nonNegativeInt(value: number | undefined, fallback: number, name: string): number {
  const n = value ?? fallback
  if (!Number.isInteger(n) || n < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${String(n)}`)
  }
  return n
}

/** Sample variance (unbiased, divides by `n - 1`); returns `0` for `n <= 1`. */
export function sampleVariance(values: readonly number[]): number {
  const n = values.length
  if (n <= 1) return 0
  let sum = 0
  for (const v of values) sum += v
  const mean = sum / n
  let sq = 0
  for (const v of values) {
    const d = v - mean
    sq += d * d
  }
  return sq / (n - 1)
}

/** Arithmetic mean of a non-empty array of numbers. */
export function meanOf(values: readonly number[]): number {
  let sum = 0
  for (const v of values) sum += v
  return sum / values.length
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    let bin = ''
    for (let j = 0; j < slice.length; j++) {
      bin += String.fromCharCode(slice[j]!)
    }
    chunks.push(bin)
  }
  return btoa(chunks.join(''))
}

/**
 * Turns a data URL (`data:image/png;base64,...`), raw base64 string, or `Uint8Array` into a `DecisionAsset`.
 * Browser-safe (uses `btoa`, never Node's `Buffer`).
 */
export function assetOf(input: string | Uint8Array, format?: DecisionAsset['format']): DecisionAsset {
  if (input instanceof Uint8Array) {
    if (!format || !ASSET_FORMATS.has(format)) {
      throw new TypeError(`assetOf(Uint8Array, format): pass format as one of ${[...ASSET_FORMATS].join(', ')}`)
    }
    return {
      type: format === 'pdf' ? 'document' : 'image',
      format,
      data_base64: bytesToBase64(input),
    }
  }
  const trimmed = input.trim()
  if (trimmed.startsWith('data:')) {
    const comma = trimmed.indexOf(',')
    if (comma === -1) throw new TypeError('assetOf: malformed data URL (missing comma)')
    const header = trimmed.slice(5, comma)
    const data = trimmed.slice(comma + 1).replace(/\s+/g, '')
    const [mimeRaw, ...params] = header.split(';')
    if (!params.some((p) => p.trim().toLowerCase() === 'base64')) {
      throw new TypeError('assetOf: data URL must be base64-encoded (include ";base64,")')
    }
    const mime = (mimeRaw ?? '').trim().toLowerCase()
    const inferred = MIME_TO_FORMAT[mime]
    const resolved = format ?? inferred
    if (!resolved || !ASSET_FORMATS.has(resolved)) {
      throw new TypeError(`assetOf: unsupported media type "${mime || '(empty)'}"`)
    }
    if (!data) throw new TypeError('assetOf: data URL payload is empty')
    return {
      type: resolved === 'pdf' ? 'document' : 'image',
      format: resolved,
      data_base64: data,
    }
  }
  if (!format || !ASSET_FORMATS.has(format)) {
    throw new TypeError(`assetOf(base64, format): pass a data URL or specify format (${[...ASSET_FORMATS].join(', ')})`)
  }
  const data = trimmed.replace(/\s+/g, '')
  if (!data) throw new TypeError('assetOf: base64 payload is empty')
  return {
    type: format === 'pdf' ? 'document' : 'image',
    format,
    data_base64: data,
  }
}

function isDecisionAsset(value: unknown): value is DecisionAsset {
  return (
    isRecord(value) &&
    typeof value.format === 'string' &&
    ASSET_FORMATS.has(value.format as DecisionAsset['format']) &&
    typeof value.data_base64 === 'string'
  )
}

function isRepresentation(value: unknown): value is Representation {
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  if (keys.length === 0 || keys.length > 2) return false
  if (!('state' in value) || value.state === undefined) return false
  for (const key of keys) {
    if (key !== 'state' && key !== 'assets') return false
  }
  const s = value.state
  if (typeof s !== 'string' && (typeof s !== 'object' || s === null)) return false
  if (value.assets !== undefined) {
    if (!isRecord(value.assets)) return false
    for (const asset of Object.values(value.assets)) {
      if (!isDecisionAsset(asset)) return false
    }
  }
  return true
}

/** Resolves any domain value `T` (via optional `represent`) into `{ state, assets? }`. */
export async function toRepresentation<T>(item: T, index: number, represent?: Represent<T>): Promise<Representation> {
  const raw: unknown = represent ? await represent(item, index) : item
  if (isRepresentation(raw)) {
    return raw.assets && Object.keys(raw.assets).length > 0
      ? { state: raw.state, assets: raw.assets }
      : { state: raw.state }
  }
  if (typeof raw === 'string' || Array.isArray(raw) || isRecord(raw)) {
    return { state: raw as DecisionText }
  }
  return { state: String(raw) }
}

/**
 * Maps `fn` over `items` with bounded concurrency (`limit`) and `AbortSignal` support.
 * Preserves input order, stops launching new work on abort or error, and cleans up abort listeners.
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const max = positiveInt(limit, DEFAULT_PARALLEL, 'parallel')
  throwIfAborted(signal)
  if (items.length === 0) return []

  const results = new Array<R>(items.length)
  let nextIndex = 0
  let failed = false
  let firstError: unknown

  const workerCount = Math.min(max, items.length)

  const runWorkers = async (): Promise<void> => {
    const worker = async (): Promise<void> => {
      while (!failed && !signal?.aborted) {
        const idx = nextIndex++
        if (idx >= items.length) return
        try {
          const res = await fn(items[idx]!, idx)
          if (failed || signal?.aborted) return
          results[idx] = res
        } catch (err) {
          if (!failed) {
            failed = true
            firstError = err
          }
          return
        }
      }
    }
    await Promise.all(Array.from({ length: workerCount }, () => worker()))
  }

  if (!signal) {
    await runWorkers()
    if (failed) throw firstError
    return results
  }

  let onAbort: (() => void) | undefined
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => {
      failed = true
      reject(abortError(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

  try {
    await Promise.race([runWorkers(), abortPromise])
    throwIfAborted(signal)
    if (failed) throw firstError
    return results
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

type ValidatedAnswer = { ok: true; answer: DecisionAnswer } | { ok: false; kind: 'refused' | 'malformed' }

function validateDistribution(
  probs: unknown,
  allowedKeys: readonly string[],
  requireSumToOne: boolean,
  requireAllKeys: boolean,
): Record<string, number> | null {
  if (!isRecord(probs)) return null
  const allowed = new Set(allowedKeys)
  const out: Record<string, number> = {}
  let sum = 0
  for (const [k, v] of Object.entries(probs)) {
    if (!isProb(v)) return null
    if (!allowed.has(k)) {
      // Unknown keys with non-zero mass indicate a corrupted distribution.
      if (v > 1e-6) return null
      continue
    }
    out[k] = v
    sum += v
  }
  if (requireAllKeys) {
    for (const k of allowedKeys) {
      if (!(k in out)) return null
    }
  } else {
    for (const k of allowedKeys) {
      if (!(k in out)) out[k] = 0
    }
  }
  if (requireSumToOne && Math.abs(sum - 1) > PROB_SUM_TOLERANCE) {
    return null
  }
  return out
}

function validateAnswer(question: DecisionQuestion, raw: unknown): ValidatedAnswer {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return { ok: false, kind: 'malformed' }
  }
  if (raw.type === 'refusal') {
    return { ok: false, kind: 'refused' }
  }

  switch (question.type) {
    case 'noul':
    case 'predicate': {
      if (raw.type !== 'noul' || !isProb(raw.noul)) return { ok: false, kind: 'malformed' }
      return { ok: true, answer: raw as unknown as NoulAnswer }
    }
    case 'choice': {
      if (raw.type !== 'choice' || typeof raw.choice !== 'string') return { ok: false, kind: 'malformed' }
      const keys = Object.keys(question.criteria)
      if (!keys.includes(raw.choice)) return { ok: false, kind: 'malformed' }
      if (raw.probabilities !== undefined) {
        const dist = validateDistribution(raw.probabilities, keys, true, false)
        if (!dist) return { ok: false, kind: 'malformed' }
        return { ok: true, answer: { ...(raw as unknown as ChoiceAnswer), probabilities: dist } }
      }
      const oneHot: Record<string, number> = {}
      for (const k of keys) oneHot[k] = k === raw.choice ? 1 : 0
      return { ok: true, answer: { ...(raw as unknown as ChoiceAnswer), probabilities: oneHot } }
    }
    case 'multi_choice': {
      if (raw.type !== 'multi_choice' || !Array.isArray(raw.choices)) return { ok: false, kind: 'malformed' }
      const keys = Object.keys(question.criteria)
      const allowed = new Set(keys)
      for (const c of raw.choices) {
        if (typeof c !== 'string' || !allowed.has(c)) return { ok: false, kind: 'malformed' }
      }
      if (raw.probabilities !== undefined) {
        const dist = validateDistribution(raw.probabilities, keys, false, true)
        if (!dist) return { ok: false, kind: 'malformed' }
        return { ok: true, answer: { ...(raw as unknown as MultiChoiceAnswer), probabilities: dist } }
      }
      const picked = new Set(raw.choices as string[])
      const point: Record<string, number> = {}
      for (const k of keys) point[k] = picked.has(k) ? 1 : 0
      return { ok: true, answer: { ...(raw as unknown as MultiChoiceAnswer), probabilities: point } }
    }
    case 'score': {
      const maxLevel = question.criteria.length - 1
      if (
        raw.type !== 'score' ||
        typeof raw.score !== 'number' ||
        !Number.isFinite(raw.score) ||
        raw.score < -SCORE_EPSILON ||
        raw.score > maxLevel + SCORE_EPSILON
      ) {
        return { ok: false, kind: 'malformed' }
      }
      const clamped = Math.min(maxLevel, Math.max(0, raw.score))
      if (raw.probabilities !== undefined) {
        const keys = question.criteria.map((_, i) => String(i))
        const dist = validateDistribution(raw.probabilities, keys, true, false)
        if (!dist) return { ok: false, kind: 'malformed' }
        return { ok: true, answer: { ...(raw as unknown as ScoreAnswer), score: clamped, probabilities: dist } }
      }
      return { ok: true, answer: { ...(raw as unknown as ScoreAnswer), score: clamped } }
    }
    case 'box': {
      if (raw.type !== 'box' || !isRecord(raw.box)) return { ok: false, kind: 'malformed' }
      const { top, bottom, left, right } = raw.box
      if (!isProb(top) || !isProb(bottom) || !isProb(left) || !isProb(right) || top > bottom || left > right) {
        return { ok: false, kind: 'malformed' }
      }
      return { ok: true, answer: raw as unknown as BoxAnswer }
    }
    case 'extract_text':
    case 'extract_date':
    case 'extract_time':
    case 'extract_datetime': {
      if (raw.type !== question.type) return { ok: false, kind: 'malformed' }
      if (raw.value !== null && typeof raw.value !== 'string') return { ok: false, kind: 'malformed' }
      if (raw.p_null !== undefined && !isProb(raw.p_null)) return { ok: false, kind: 'malformed' }
      return { ok: true, answer: raw as unknown as ExtractAnswer<typeof question.type, string> }
    }
    case 'extract_number':
    case 'extract_duration': {
      if (raw.type !== question.type) return { ok: false, kind: 'malformed' }
      if (raw.value !== null && (typeof raw.value !== 'number' || !Number.isFinite(raw.value))) {
        return { ok: false, kind: 'malformed' }
      }
      if (raw.p_null !== undefined && !isProb(raw.p_null)) return { ok: false, kind: 'malformed' }
      return { ok: true, answer: raw as unknown as ExtractAnswer<typeof question.type, number> }
    }
    case 'multi_extract_text':
    case 'multi_extract_date': {
      if (raw.type !== question.type) return { ok: false, kind: 'malformed' }
      if (raw.value !== null && (!Array.isArray(raw.value) || !raw.value.every((v) => typeof v === 'string'))) {
        return { ok: false, kind: 'malformed' }
      }
      if (raw.p_null !== undefined && !isProb(raw.p_null)) return { ok: false, kind: 'malformed' }
      return { ok: true, answer: raw as unknown as MultiExtractAnswer<typeof question.type, string> }
    }
    case 'multi_extract_number': {
      if (raw.type !== question.type) return { ok: false, kind: 'malformed' }
      if (
        raw.value !== null &&
        (!Array.isArray(raw.value) || !raw.value.every((v) => typeof v === 'number' && Number.isFinite(v)))
      ) {
        return { ok: false, kind: 'malformed' }
      }
      if (raw.p_null !== undefined && !isProb(raw.p_null)) return { ok: false, kind: 'malformed' }
      return { ok: true, answer: raw as unknown as MultiExtractAnswer<'multi_extract_number', number> }
    }
    case 'extract_estimate': {
      if (raw.type !== 'extract_estimate') return { ok: false, kind: 'malformed' }
      const v = raw.value
      if (v !== null && typeof v !== 'string' && (typeof v !== 'number' || !Number.isFinite(v))) {
        return { ok: false, kind: 'malformed' }
      }
      if (raw.p_null !== undefined && !isProb(raw.p_null)) return { ok: false, kind: 'malformed' }
      if (raw.p_below !== undefined && !isProb(raw.p_below)) return { ok: false, kind: 'malformed' }
      if (raw.p_above !== undefined && !isProb(raw.p_above)) return { ok: false, kind: 'malformed' }
      return { ok: true, answer: raw as unknown as EstimateAnswer }
    }
    case 'extract_forecast': {
      if (raw.type !== 'extract_forecast') return { ok: false, kind: 'malformed' }
      if (
        raw.value !== null &&
        (!Array.isArray(raw.value) ||
          !raw.value.every((v) => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))))
      ) {
        return { ok: false, kind: 'malformed' }
      }
      if (raw.p_null !== undefined && !isProb(raw.p_null)) return { ok: false, kind: 'malformed' }
      return { ok: true, answer: raw as unknown as ForecastAnswer }
    }
  }
}

export interface SampledQuestionBucket<A extends DecisionAnswer = DecisionAnswer> {
  valid: A[]
  stats: SampleStats
}

export interface AskSampledResult<Q extends DecisionQuestions = DecisionQuestions> {
  questions: { [K in keyof Q]: SampledQuestionBucket }
  calls: number
  truncated: boolean
  model?: string
}

export interface AskSampledOptions {
  samples?: number
  retries?: number
  parallel?: number
  signal?: AbortSignal
}

/**
 * Issues `samples` parallel decision requests (bounded by `parallel`) and validates every answer.
 * Refusals and malformed distributions are tracked separately and never coerced to `0.0`.
 * When `retries > 0`, missing/refused questions are re-asked up to `retries` extra rounds.
 */
export async function askSampled<Q extends DecisionQuestions>(
  decide: Decide,
  request: DecisionRequest<Q>,
  opts: AskSampledOptions = {},
): Promise<AskSampledResult<Q>> {
  const samples = positiveInt(opts.samples, 1, 'samples')
  const retries = nonNegativeInt(opts.retries, 0, 'retries')
  const parallel = positiveInt(opts.parallel, DEFAULT_PARALLEL, 'parallel')
  const { signal } = opts

  const keys = Object.keys(request.questions) as (keyof Q & string)[]
  if (keys.length === 0) {
    throw new TypeError('askSampled: request.questions must contain at least one question')
  }

  const buckets: Record<string, SampledQuestionBucket> = {}
  for (const key of keys) {
    buckets[key] = {
      valid: [],
      stats: { requested: samples, valid: 0, refused: 0, malformed: 0 },
    }
  }

  let calls = 0
  let truncated = false
  let model: string | undefined

  const recordResponse = (subsetKeys: readonly string[], response: unknown): void => {
    const respRecord = isRecord(response) ? response : null
    if (respRecord?.truncated === true) truncated = true
    if (typeof respRecord?.model === 'string') model = respRecord.model
    const answers = respRecord && isRecord(respRecord.answers) ? respRecord.answers : null
    for (const key of subsetKeys) {
      const bucket = buckets[key]!
      const raw = answers ? answers[key] : undefined
      const checked = validateAnswer(request.questions[key]!, raw)
      if (checked.ok) {
        bucket.valid.push(checked.answer)
        bucket.stats.valid++
      } else if (checked.kind === 'refused') {
        bucket.stats.refused++
      } else {
        bucket.stats.malformed++
      }
    }
  }

  // Initial parallel sample batch.
  const initialTokens = Array.from({ length: samples }, (_, i) => i)
  const initialResponses = await mapLimit(
    initialTokens,
    parallel,
    async () => {
      throwIfAborted(signal)
      calls++
      return decide(request, signal ? { signal } : undefined)
    },
    signal,
  )
  for (const resp of initialResponses) {
    recordResponse(keys, resp)
  }

  // Transparently retry only questions that still need valid samples.
  for (let attempt = 0; attempt < retries; attempt++) {
    throwIfAborted(signal)
    // Group how many more samples each deficient question needs; issue only the max needed in parallel.
    const neededByKey: { key: string; need: number }[] = []
    let maxNeed = 0
    for (const key of keys) {
      const need = samples - buckets[key]!.valid.length
      if (need > 0) {
        neededByKey.push({ key, need })
        if (need > maxNeed) maxNeed = need
      }
    }
    if (neededByKey.length === 0) break

    const retryCalls = Array.from({ length: maxNeed }, (_, round) => {
      const subsetKeys = neededByKey.filter((entry) => round < entry.need).map((entry) => entry.key)
      const subsetQuestions: Record<string, DecisionQuestion> = {}
      for (const k of subsetKeys) subsetQuestions[k] = request.questions[k]!
      return { subsetKeys, subRequest: { ...request, questions: subsetQuestions } as DecisionRequest }
    })

    const retryResponses = await mapLimit(
      retryCalls,
      parallel,
      async (entry) => {
        throwIfAborted(signal)
        calls++
        return {
          subsetKeys: entry.subsetKeys,
          response: await decide(entry.subRequest, signal ? { signal } : undefined),
        }
      },
      signal,
    )
    for (const { subsetKeys, response } of retryResponses) {
      recordResponse(subsetKeys, response)
    }
  }

  return {
    questions: buckets as { [K in keyof Q]: SampledQuestionBucket },
    calls,
    truncated,
    model,
  }
}

function buildRequest<Q extends DecisionQuestions>(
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
// Low-level validated primitives
// ---------------------------------------------------------------------------

export interface YesNoOptions extends DecideOptions {
  /** Threshold for `yes`. Default `0.5`. */
  min?: number
  trueCriteria?: DecisionText
  falseCriteria?: DecisionText
}

export interface YesNoResult {
  /** Mean probability in `[0, 1]`, or `null` when all samples were refused/malformed. */
  probability: number | null
  /** True iff `probability !== null && probability >= min`. */
  yes: boolean
  /** True when zero valid samples were obtained. */
  missing: boolean
  /** Sample variance across valid samples (`0` when <= 1 valid sample). */
  variance: number
  values: number[]
  samples: SampleStats
  calls: number
}

/** Asks whether an explicit plain-English statement is true about `item` (`noul`). */
export async function yesNo(item: Item, statement: DecisionText, opts: YesNoOptions): Promise<YesNoResult> {
  const min = opts.min ?? 0.5
  const rep = await toRepresentation(item, 0)
  const question: NoulQuestion = {
    type: 'noul',
    instructions: statement,
    ...(opts.trueCriteria !== undefined || opts.falseCriteria !== undefined
      ? {
          criteria: {
            ...(opts.trueCriteria !== undefined ? { true: opts.trueCriteria } : {}),
            ...(opts.falseCriteria !== undefined ? { false: opts.falseCriteria } : {}),
          },
        }
      : {}),
  }
  const sampled = await askSampled(opts.decide, buildRequest(rep, { q: question }, opts), opts)
  const bucket = sampled.questions.q
  const values = (bucket.valid as NoulAnswer[]).map((a) => a.noul)
  if (values.length === 0) {
    return {
      probability: null,
      yes: false,
      missing: true,
      variance: 0,
      values: [],
      samples: bucket.stats,
      calls: sampled.calls,
    }
  }
  const probability = meanOf(values)
  return {
    probability,
    yes: probability >= min,
    missing: false,
    variance: sampleVariance(values),
    values,
    samples: bucket.stats,
    calls: sampled.calls,
  }
}

export interface ClassifyOptions extends DecideOptions {
  instructions?: DecisionText
}

export interface ClassifyResult<K extends string = string> {
  choice: K | null
  probability: number | null
  probabilities: Record<K, number> | null
  missing: boolean
  /** Sample variance of the winning choice's probability across valid samples. */
  variance: number
  samples: SampleStats
  calls: number
}

/** Picks one option from explicit `{ label: description }` criteria (`choice`). */
export async function classify<K extends string>(
  item: Item,
  options: Record<K, DecisionText | null>,
  opts: ClassifyOptions,
): Promise<ClassifyResult<K>> {
  const keys = Object.keys(options) as K[]
  if (keys.length === 0) {
    throw new TypeError('classify: options must have at least one option')
  }
  const rep = await toRepresentation(item, 0)
  const question: ChoiceQuestion = {
    type: 'choice',
    instructions: opts.instructions ?? 'Choose the option that best matches.',
    criteria: options,
  }
  const sampled = await askSampled(opts.decide, buildRequest(rep, { q: question }, opts), opts)
  const bucket = sampled.questions.q
  const answers = bucket.valid as ChoiceAnswer<K>[]
  if (answers.length === 0) {
    return {
      choice: null,
      probability: null,
      probabilities: null,
      missing: true,
      variance: 0,
      samples: bucket.stats,
      calls: sampled.calls,
    }
  }

  const perKey: Record<string, number[]> = {}
  for (const k of keys) perKey[k] = []
  for (const ans of answers) {
    const probs = ans.probabilities
    for (const k of keys) {
      perKey[k]!.push(probs?.[k] ?? 0)
    }
  }

  const meanProbs = {} as Record<K, number>
  let bestKey: K = keys[0]!
  let bestProb = -1
  for (const k of keys) {
    const p = meanOf(perKey[k]!)
    meanProbs[k] = p
    if (p > bestProb) {
      bestProb = p
      bestKey = k
    }
  }

  return {
    choice: bestKey,
    probability: bestProb,
    probabilities: meanProbs,
    missing: false,
    variance: sampleVariance(perKey[bestKey]!),
    samples: bucket.stats,
    calls: sampled.calls,
  }
}

export interface MultiClassifyOptions extends DecideOptions {
  instructions?: DecisionText
  /** Minimum probability to include a label in `choices`. Default `0.5`. */
  min?: number
}

export interface MultiClassifyResult<K extends string = string> {
  choices: K[]
  probabilities: Record<K, number> | null
  missing: boolean
  variance: Record<K, number> | null
  samples: SampleStats
  calls: number
}

/** Picks every option that applies independently (`multi_choice`). */
export async function multiClassify<K extends string>(
  item: Item,
  options: Record<K, DecisionText | null>,
  opts: MultiClassifyOptions,
): Promise<MultiClassifyResult<K>> {
  const keys = Object.keys(options) as K[]
  if (keys.length === 0) {
    throw new TypeError('multiClassify: options must have at least one option')
  }
  const min = opts.min ?? 0.5
  const rep = await toRepresentation(item, 0)
  const question: MultiChoiceQuestion = {
    type: 'multi_choice',
    instructions: opts.instructions ?? 'Select all options that apply.',
    criteria: options,
  }
  const sampled = await askSampled(opts.decide, buildRequest(rep, { q: question }, opts), opts)
  const bucket = sampled.questions.q
  const answers = bucket.valid as MultiChoiceAnswer<K>[]
  if (answers.length === 0) {
    return {
      choices: [],
      probabilities: null,
      missing: true,
      variance: null,
      samples: bucket.stats,
      calls: sampled.calls,
    }
  }

  const perKey: Record<string, number[]> = {}
  for (const k of keys) perKey[k] = []
  for (const ans of answers) {
    const probs = ans.probabilities
    for (const k of keys) {
      perKey[k]!.push(probs?.[k] ?? 0)
    }
  }

  const meanProbs = {} as Record<K, number>
  const variances = {} as Record<K, number>
  for (const k of keys) {
    meanProbs[k] = meanOf(perKey[k]!)
    variances[k] = sampleVariance(perKey[k]!)
  }
  const choices = keys
    .filter((k) => meanProbs[k] >= min)
    .sort((a, b) => meanProbs[b] - meanProbs[a] || keys.indexOf(a) - keys.indexOf(b))

  return {
    choices,
    probabilities: meanProbs,
    missing: false,
    variance: variances,
    samples: bucket.stats,
    calls: sampled.calls,
  }
}

export interface RateOptions extends DecideOptions {
  instructions?: DecisionText
}

export interface RateResult {
  /** Mean expected score in `[0, levels.length - 1]`, or `null` when missing. */
  score: number | null
  /** Mean score normalized to `[0, 1]`, or `null` when missing. */
  normalized: number | null
  /** Nearest discrete level index, or `null` when missing. */
  levelIndex: number | null
  /** Level description at `levelIndex`, or `null` when missing. */
  level: DecisionText | null
  /** Mean probability per level (when provided by all valid samples). */
  probabilities: number[] | null
  missing: boolean
  variance: number
  samples: SampleStats
  calls: number
}

/** Rates `item` on an ordered scale of explicit levels, lowest first (`score`). */
export async function rate(item: Item, levels: readonly DecisionText[], opts: RateOptions): Promise<RateResult> {
  if (levels.length < 2) {
    throw new TypeError('rate: levels must contain at least 2 ordered levels (lowest first)')
  }
  const rep = await toRepresentation(item, 0)
  const question: ScoreQuestion = {
    type: 'score',
    instructions: opts.instructions ?? 'Rate this item on the given scale.',
    criteria: levels,
  }
  const sampled = await askSampled(opts.decide, buildRequest(rep, { q: question }, opts), opts)
  const bucket = sampled.questions.q
  const answers = bucket.valid as ScoreAnswer[]
  if (answers.length === 0) {
    return {
      score: null,
      normalized: null,
      levelIndex: null,
      level: null,
      probabilities: null,
      missing: true,
      variance: 0,
      samples: bucket.stats,
      calls: sampled.calls,
    }
  }

  const scores = answers.map((a) => a.score)
  const score = meanOf(scores)
  const normalized = score / (levels.length - 1)
  const levelIndex = Math.min(levels.length - 1, Math.max(0, Math.round(score)))

  let probabilities: number[] | null = null
  if (answers.every((a) => a.probabilities !== undefined)) {
    probabilities = levels.map((_, i) => meanOf(answers.map((a) => a.probabilities?.[String(i)] ?? 0)))
  }

  return {
    score,
    normalized,
    levelIndex,
    level: levels[levelIndex]!,
    probabilities,
    missing: false,
    variance: sampleVariance(scores),
    samples: bucket.stats,
    calls: sampled.calls,
  }
}

export interface BoundingBox {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
  center: { x: number; y: number }
  area: number
}

export interface LocateResult {
  box: BoundingBox | null
  missing: boolean
  /** Mean variance across the four coordinates (`top`, `bottom`, `left`, `right`). */
  variance: number
  samples: SampleStats
  calls: number
}

/** Locates a described target in an image (`box`), returning normalized coordinates, `center`, and `area`. */
export async function locate(item: Item, target: DecisionText, opts: DecideOptions): Promise<LocateResult> {
  const rep = await toRepresentation(item, 0)
  const question: BoxQuestion = {
    type: 'box',
    instructions: target,
  }
  const sampled = await askSampled(opts.decide, buildRequest(rep, { q: question }, opts), opts)
  const bucket = sampled.questions.q
  const answers = bucket.valid as BoxAnswer[]
  if (answers.length === 0) {
    return {
      box: null,
      missing: true,
      variance: 0,
      samples: bucket.stats,
      calls: sampled.calls,
    }
  }

  const tops = answers.map((a) => a.box.top)
  const bottoms = answers.map((a) => a.box.bottom)
  const lefts = answers.map((a) => a.box.left)
  const rights = answers.map((a) => a.box.right)

  const top = meanOf(tops)
  const bottom = meanOf(bottoms)
  const left = meanOf(lefts)
  const right = meanOf(rights)
  const width = Math.max(0, right - left)
  const height = Math.max(0, bottom - top)

  return {
    box: {
      top,
      bottom,
      left,
      right,
      width,
      height,
      center: { x: (left + right) / 2, y: (top + bottom) / 2 },
      area: width * height,
    },
    missing: false,
    variance: meanOf([sampleVariance(tops), sampleVariance(bottoms), sampleVariance(lefts), sampleVariance(rights)]),
    samples: bucket.stats,
    calls: sampled.calls,
  }
}

export type ExtractKind = 'text' | 'number' | 'date' | 'time' | 'datetime' | 'duration' | 'texts' | 'numbers' | 'dates'

type ExtractValueFor<K extends ExtractKind> = K extends 'number' | 'duration'
  ? number
  : K extends 'texts' | 'dates'
    ? string[]
    : K extends 'numbers'
      ? number[]
      : string

export interface ExtractSpec<K extends ExtractKind = ExtractKind> {
  kind: K
  instructions: string
  unit?: string
  nullThreshold?: number
  integer?: boolean
  decimals?: number
}

export interface ExtractResult<V> {
  /** Extracted value, or `null` when absent from the state (or when `missing` is true). */
  value: V | null
  /** True when the model refused or returned malformed output (distinct from a valid `value: null`). */
  missing: boolean
  pNull: number | null
  variance: number
  samples: SampleStats
  calls: number
}

function toExtractQuestion(
  spec: ExtractSpec,
): ExtractQuestion | ExtractNumberQuestion | MultiExtractQuestion | MultiExtractNumberQuestion {
  const baseCriteria =
    spec.unit !== undefined || spec.nullThreshold !== undefined
      ? {
          ...(spec.unit !== undefined ? { unit: spec.unit } : {}),
          ...(spec.nullThreshold !== undefined ? { null_threshold: spec.nullThreshold } : {}),
        }
      : undefined
  const numCriteria =
    baseCriteria || spec.integer !== undefined || spec.decimals !== undefined
      ? {
          ...baseCriteria,
          ...(spec.integer !== undefined ? { integer: spec.integer } : {}),
          ...(spec.decimals !== undefined ? { decimals: spec.decimals } : {}),
        }
      : undefined

  switch (spec.kind) {
    case 'text':
      return {
        type: 'extract_text',
        instructions: spec.instructions,
        ...(baseCriteria ? { criteria: baseCriteria } : {}),
      }
    case 'date':
      return {
        type: 'extract_date',
        instructions: spec.instructions,
        ...(baseCriteria ? { criteria: baseCriteria } : {}),
      }
    case 'time':
      return {
        type: 'extract_time',
        instructions: spec.instructions,
        ...(baseCriteria ? { criteria: baseCriteria } : {}),
      }
    case 'datetime':
      return {
        type: 'extract_datetime',
        instructions: spec.instructions,
        ...(baseCriteria ? { criteria: baseCriteria } : {}),
      }
    case 'number':
      return {
        type: 'extract_number',
        instructions: spec.instructions,
        ...(numCriteria ? { criteria: numCriteria } : {}),
      }
    case 'duration':
      return {
        type: 'extract_duration',
        instructions: spec.instructions,
        ...(numCriteria ? { criteria: numCriteria } : {}),
      }
    case 'texts':
      return {
        type: 'multi_extract_text',
        instructions: spec.instructions,
        ...(baseCriteria ? { criteria: baseCriteria } : {}),
      }
    case 'dates':
      return {
        type: 'multi_extract_date',
        instructions: spec.instructions,
        ...(baseCriteria ? { criteria: baseCriteria } : {}),
      }
    case 'numbers':
      return {
        type: 'multi_extract_number',
        instructions: spec.instructions,
        ...(numCriteria ? { criteria: numCriteria } : {}),
      }
  }
}

function modalValue<V>(values: readonly V[]): V {
  const counts = new Map<string, { value: V; count: number }>()
  for (const v of values) {
    const key = JSON.stringify(v)
    const entry = counts.get(key)
    if (entry) entry.count++
    else counts.set(key, { value: v, count: 1 })
  }
  let best: { value: V; count: number } | undefined
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) best = entry
  }
  return best!.value
}

/** Extracts a typed value (or list of values) from `item` (`extract_*` / `multi_extract_*`). */
export async function extract<K extends ExtractKind>(
  item: Item,
  spec: ExtractSpec<K>,
  opts: DecideOptions,
): Promise<ExtractResult<ExtractValueFor<K>>> {
  const rep = await toRepresentation(item, 0)
  const question = toExtractQuestion(spec)
  const sampled = await askSampled(opts.decide, buildRequest(rep, { q: question }, opts), opts)
  const bucket = sampled.questions.q
  const answers = bucket.valid as (ExtractAnswer<string, unknown> | MultiExtractAnswer<string, unknown>)[]
  if (answers.length === 0) {
    return {
      value: null,
      missing: true,
      pNull: null,
      variance: 0,
      samples: bucket.stats,
      calls: sampled.calls,
    }
  }

  const pNulls = answers.map((a) => a.p_null).filter((v): v is number => typeof v === 'number')
  const pNull = pNulls.length > 0 ? meanOf(pNulls) : null

  if (spec.kind === 'number' || spec.kind === 'duration') {
    const nums = answers.map((a) => a.value).filter((v): v is number => typeof v === 'number')
    const nulls = answers.length - nums.length
    if (nums.length === 0 || nulls > nums.length) {
      return { value: null, missing: false, pNull, variance: 0, samples: bucket.stats, calls: sampled.calls }
    }
    return {
      value: meanOf(nums) as ExtractValueFor<K>,
      missing: false,
      pNull,
      variance: sampleVariance(nums),
      samples: bucket.stats,
      calls: sampled.calls,
    }
  }

  const nonNull = answers.map((a) => a.value).filter((v): v is ExtractValueFor<K> => v !== null)
  const nulls = answers.length - nonNull.length
  if (nonNull.length === 0 || nulls > nonNull.length) {
    return { value: null, missing: false, pNull, variance: 0, samples: bucket.stats, calls: sampled.calls }
  }
  return {
    value: modalValue(nonNull),
    missing: false,
    pNull,
    variance: 0,
    samples: bucket.stats,
    calls: sampled.calls,
  }
}

export interface EstimateSpec {
  instructions: string
  min: number | string
  max: number | string
  step?: number | 'month' | 'year'
  scale?: 'linear' | 'log'
  unit?: string
  nullThreshold?: number
}

export interface ForecastSpec extends EstimateSpec {
  horizon: number
  interval: ForecastSettings['interval']
}

export interface EstimateResult {
  value: number | string | null
  mean: number | string | null
  median: number | string | null
  p10: number | string | null
  p90: number | string | null
  pBelow: number | null
  pAbove: number | null
  missing: boolean
  variance: number
  samples: SampleStats
  calls: number
}

export interface ForecastResult {
  value: (number | string)[] | null
  mean: (number | string)[] | null
  median: (number | string)[] | null
  p10: (number | string)[] | null
  p90: (number | string)[] | null
  steps: DecisionDistribution[] | null
  missing: boolean
  variance: number
  samples: SampleStats
  calls: number
}

function aggregateScalar(values: readonly (number | string | undefined)[]): number | string | null {
  const defined = values.filter((v): v is number | string => v !== undefined)
  if (defined.length === 0) return null
  if (defined.every((v): v is number => typeof v === 'number')) return meanOf(defined)
  return modalValue(defined)
}

function aggregateSeries(seriesList: readonly ((number | string)[] | undefined)[]): (number | string)[] | null {
  const defined = seriesList.filter((s): s is (number | string)[] => Array.isArray(s))
  if (defined.length === 0) return null
  const len = defined[0]!.length
  if (!defined.every((s) => s.length === len)) return defined[0]!
  return Array.from({ length: len }, (_, idx) => {
    const col = defined.map((s) => s[idx]!)
    if (col.every((v): v is number => typeof v === 'number')) return meanOf(col)
    return modalValue(col)
  })
}

/** Estimates an unstated number/date distribution (`extract_estimate`) or multi-step series (`extract_forecast`). */
export async function estimate(item: Item, spec: ForecastSpec, opts: DecideOptions): Promise<ForecastResult>
export async function estimate(item: Item, spec: EstimateSpec, opts: DecideOptions): Promise<EstimateResult>
export async function estimate(
  item: Item,
  spec: EstimateSpec | ForecastSpec,
  opts: DecideOptions,
): Promise<EstimateResult | ForecastResult> {
  const rep = await toRepresentation(item, 0)
  const isForecast = 'horizon' in spec && spec.horizon !== undefined

  if (isForecast) {
    const question: ForecastQuestion = {
      type: 'extract_forecast',
      instructions: spec.instructions,
      criteria: {
        min: spec.min,
        max: spec.max,
        horizon: spec.horizon,
        interval: spec.interval,
        ...(spec.step !== undefined ? { step: spec.step } : {}),
        ...(spec.scale !== undefined ? { scale: spec.scale } : {}),
        ...(spec.unit !== undefined ? { unit: spec.unit } : {}),
        ...(spec.nullThreshold !== undefined ? { null_threshold: spec.nullThreshold } : {}),
      },
    }
    const sampled = await askSampled(opts.decide, buildRequest(rep, { q: question }, opts), opts)
    const bucket = sampled.questions.q
    const answers = bucket.valid as ForecastAnswer[]
    if (answers.length === 0) {
      return {
        value: null,
        mean: null,
        median: null,
        p10: null,
        p90: null,
        steps: null,
        missing: true,
        variance: 0,
        samples: bucket.stats,
        calls: sampled.calls,
      }
    }
    const nonNullValues = answers.map((a) => a.value).filter((v): v is (number | string)[] => v !== null)
    const value = nonNullValues.length > answers.length - nonNullValues.length ? aggregateSeries(nonNullValues) : null
    const numericFirsts = nonNullValues.map((arr) => arr[0]).filter((v): v is number => typeof v === 'number')
    return {
      value,
      mean: aggregateSeries(answers.map((a) => a.mean)),
      median: aggregateSeries(answers.map((a) => a.median)),
      p10: aggregateSeries(answers.map((a) => a.p10)),
      p90: aggregateSeries(answers.map((a) => a.p90)),
      steps: answers[0]?.steps ?? null,
      missing: false,
      variance: sampleVariance(numericFirsts),
      samples: bucket.stats,
      calls: sampled.calls,
    }
  }

  const question: EstimateQuestion = {
    type: 'extract_estimate',
    instructions: spec.instructions,
    criteria: {
      min: spec.min,
      max: spec.max,
      ...(spec.step !== undefined ? { step: spec.step } : {}),
      ...(spec.scale !== undefined ? { scale: spec.scale } : {}),
      ...(spec.unit !== undefined ? { unit: spec.unit } : {}),
      ...(spec.nullThreshold !== undefined ? { null_threshold: spec.nullThreshold } : {}),
    },
  }
  const sampled = await askSampled(opts.decide, buildRequest(rep, { q: question }, opts), opts)
  const bucket = sampled.questions.q
  const answers = bucket.valid as EstimateAnswer[]
  if (answers.length === 0) {
    return {
      value: null,
      mean: null,
      median: null,
      p10: null,
      p90: null,
      pBelow: null,
      pAbove: null,
      missing: true,
      variance: 0,
      samples: bucket.stats,
      calls: sampled.calls,
    }
  }

  const nonNullValues = answers.map((a) => a.value).filter((v): v is number | string => v !== null)
  const value = nonNullValues.length > answers.length - nonNullValues.length ? aggregateScalar(nonNullValues) : null
  const numValues = nonNullValues.filter((v): v is number => typeof v === 'number')
  const pBelows = answers.map((a) => a.p_below).filter((v): v is number => typeof v === 'number')
  const pAboves = answers.map((a) => a.p_above).filter((v): v is number => typeof v === 'number')

  return {
    value,
    mean: aggregateScalar(answers.map((a) => a.mean)),
    median: aggregateScalar(answers.map((a) => a.median)),
    p10: aggregateScalar(answers.map((a) => a.p10)),
    p90: aggregateScalar(answers.map((a) => a.p90)),
    pBelow: pBelows.length > 0 ? meanOf(pBelows) : null,
    pAbove: pAboves.length > 0 ? meanOf(pAboves) : null,
    missing: false,
    variance: sampleVariance(numValues),
    samples: bucket.stats,
    calls: sampled.calls,
  }
}
