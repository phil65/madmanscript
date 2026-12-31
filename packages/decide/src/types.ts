/**
 * Wire types compatible with OpenRouter's `POST /decisions` and `acp-web`'s `client.decide(request, { signal })`.
 * Browser-safe and dependency-free.
 */

/** Plain text or structured JSON sent as state or guidance. */
export type DecisionText = string | { readonly [key: string]: unknown } | readonly unknown[]

/** Is the statement true? */
export interface NoulQuestion {
  type: 'noul' | 'predicate'
  instructions?: DecisionText | null
  criteria?: { readonly true?: DecisionText | null; readonly false?: DecisionText | null }
}

/** Pick one option from `criteria`. */
export interface ChoiceQuestion {
  type: 'choice'
  instructions?: DecisionText | null
  /** Each option label with what it means. */
  criteria: { readonly [option: string]: DecisionText | null }
}

/** Pick all options that apply, possibly none. */
export interface MultiChoiceQuestion {
  type: 'multi_choice'
  instructions?: DecisionText | null
  /** Each option label with what it means. */
  criteria: { readonly [option: string]: DecisionText | null }
}

/** Where on an ordered scale? */
export interface ScoreQuestion {
  type: 'score'
  instructions?: DecisionText | null
  /** Ordered levels, lowest first. */
  criteria: readonly DecisionText[]
}

/** Where in an image? */
export interface BoxQuestion {
  type: 'box'
  instructions: DecisionText
}

export interface ValueSettings {
  readonly unit?: string
  readonly null_threshold?: number
}

export interface NumberSettings extends ValueSettings {
  readonly integer?: boolean
  readonly decimals?: number
}

export interface EstimateSettings extends ValueSettings {
  readonly min: number | string
  readonly max: number | string
  readonly step?: number | 'month' | 'year'
  readonly scale?: 'linear' | 'log'
}

export interface ForecastSettings extends EstimateSettings {
  readonly horizon: number
  readonly interval: 'step' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year'
}

export interface ExtractQuestion {
  type: 'extract_text' | 'extract_date' | 'extract_time' | 'extract_datetime'
  instructions?: string
  criteria?: ValueSettings
}

export interface ExtractNumberQuestion {
  type: 'extract_number' | 'extract_duration'
  instructions?: string
  criteria?: NumberSettings
}

export interface MultiExtractQuestion {
  type: 'multi_extract_text' | 'multi_extract_date'
  instructions?: string
  criteria?: ValueSettings
}

export interface MultiExtractNumberQuestion {
  type: 'multi_extract_number'
  instructions?: string
  criteria?: NumberSettings
}

export interface EstimateQuestion {
  type: 'extract_estimate'
  instructions?: string
  criteria: EstimateSettings
}

export interface ForecastQuestion {
  type: 'extract_forecast'
  instructions?: string
  criteria: ForecastSettings
}

export type JudgmentQuestion = NoulQuestion | ChoiceQuestion | MultiChoiceQuestion | ScoreQuestion | BoxQuestion

export type ValueQuestion =
  | ExtractQuestion
  | ExtractNumberQuestion
  | MultiExtractQuestion
  | MultiExtractNumberQuestion
  | EstimateQuestion
  | ForecastQuestion

export type DecisionQuestion = JudgmentQuestion | ValueQuestion
export type DecisionQuestions = { readonly [name: string]: DecisionQuestion }

export interface DecisionEvidence {
  start: number
  end: number
  text: string
  score: number
  sources: { start: number; end: number; message?: number; block?: number; path?: (string | number)[] }[]
  native_sources?: {
    message: number
    block: number | null
    start?: number
    end?: number
    path?: (string | number)[]
  }[]
}

export interface NoulAnswer {
  type: 'noul'
  /** Probability in `[0, 1]` that the statement is true. */
  noul: number
  confidence?: number
  evidence?: DecisionEvidence[]
}

export interface ChoiceAnswer<Option extends string = string> {
  type: 'choice'
  choice: Option
  /** Per-option probabilities summing to 1. */
  probabilities?: Partial<Record<Option, number>>
  confidence?: number
  evidence?: DecisionEvidence[]
}

export interface MultiChoiceAnswer<Option extends string = string> {
  type: 'multi_choice'
  choices: Option[]
  /** Independent probability per option in `[0, 1]`. */
  probabilities?: Partial<Record<Option, number>>
  confidence?: number
}

export interface ScoreAnswer {
  type: 'score'
  /** Expected level in `[0, levels.length - 1]`. */
  score: number
  /** Per-level probabilities keyed by `"0"`, `"1"`, … */
  probabilities?: Record<string, number>
  legend?: Record<string, unknown>
  confidence?: number
  evidence?: DecisionEvidence[]
}

export interface BoxAnswer {
  type: 'box'
  /** Normalized coordinates in `[0, 1]`. */
  box: { top: number; bottom: number; left: number; right: number }
  confidence?: number
}

export interface ValueAnswerBase {
  confidence?: number
  p_null?: number
  source?: 'state' | 'image' | 'document'
  spell_confidence?: number
}

export interface ExtractAnswer<Type extends string, Value> extends ValueAnswerBase {
  type: Type
  value: Value | null
  guess?: Value
  span?: number[]
  unit?: string
}

export interface MultiExtractAnswer<Type extends string, Value> extends ValueAnswerBase {
  type: Type
  value: Value[] | null
  guess?: Value[]
  spans?: (number[] | null)[]
  confidences?: number[]
}

export interface DecisionDistribution {
  value: number | string | null
  mean?: number | string
  median?: number | string
  p10?: number | string
  p90?: number | string
  p_below?: number
  p_above?: number
  quantiles?: (number | string)[]
}

export interface EstimateAnswer extends ValueAnswerBase, DecisionDistribution {
  type: 'extract_estimate'
  guess?: number | string
}

export interface ForecastAnswer extends ValueAnswerBase {
  type: 'extract_forecast'
  value: (number | string)[] | null
  guess?: (number | string)[]
  mean?: (number | string)[]
  median?: (number | string)[]
  p10?: (number | string)[]
  p90?: (number | string)[]
  steps?: DecisionDistribution[]
}

interface ValueAnswers {
  extract_text: ExtractAnswer<'extract_text', string>
  extract_number: ExtractAnswer<'extract_number', number>
  extract_date: ExtractAnswer<'extract_date', string>
  extract_time: ExtractAnswer<'extract_time', string>
  extract_datetime: ExtractAnswer<'extract_datetime', string>
  extract_duration: ExtractAnswer<'extract_duration', number>
  extract_estimate: EstimateAnswer
  extract_forecast: ForecastAnswer
  multi_extract_text: MultiExtractAnswer<'multi_extract_text', string>
  multi_extract_number: MultiExtractAnswer<'multi_extract_number', number>
  multi_extract_date: MultiExtractAnswer<'multi_extract_date', string>
}

/** The model declined this question. Never treated as `0.0` or `"no"`. */
export interface RefusalAnswer {
  type: 'refusal'
}

type OptionOf<Q> = Q extends { criteria: infer C } ? `${Exclude<keyof C, symbol>}` : string

export type DecisionAnswerTo<Q extends DecisionQuestion> =
  | RefusalAnswer
  | (Q extends NoulQuestion
      ? NoulAnswer
      : Q extends ChoiceQuestion
        ? ChoiceAnswer<OptionOf<Q>>
        : Q extends MultiChoiceQuestion
          ? MultiChoiceAnswer<OptionOf<Q>>
          : Q extends ScoreQuestion
            ? ScoreAnswer
            : Q extends BoxQuestion
              ? BoxAnswer
              : Q extends ValueQuestion
                ? ValueAnswers[Q['type']]
                : never)

export type DecisionAnswer = DecisionAnswerTo<DecisionQuestion>

export interface DecisionAsset {
  type?: 'image' | 'document'
  format: 'png' | 'jpg' | 'jpeg' | 'webp' | 'pdf'
  data_base64: string
}

export interface DecisionRequest<Q extends DecisionQuestions = DecisionQuestions> {
  model?: string
  state?: DecisionText
  questions: Q
  assets?: Record<string, DecisionAsset>
  reference_date?: string
  provider?: Record<string, unknown>
  session_id?: string
  trace?: Record<string, unknown>
  user?: string
}

export interface DecisionUsage {
  input_tokens: number
  output_tokens: number
  cost?: number
  state_tokens?: number
  image_tokens?: number
  schema_tokens?: number
  passes?: number
  [field: string]: unknown
}

export interface DecisionResponse<Q extends DecisionQuestions = DecisionQuestions> {
  model?: string
  answers: { [Name in keyof Q]: DecisionAnswerTo<Q[Name]> }
  usage?: DecisionUsage
  id?: string
  provider?: string
  truncated?: boolean
  state_text?: string | null
  annotations?: { type: 'url_citation'; url_citation: { url: string; title?: string; content?: string } }[]
}

/**
 * Transport function supplied by the caller.
 * Structurally compatible with `acp-web`'s `(req, opts) => client.decide(req, opts)` and OpenRouter's `POST /decisions`.
 */
export type Decide = (request: DecisionRequest, options?: { signal?: AbortSignal }) => Promise<DecisionResponse>

/** What a decision model sees for an item: text/JSON state plus optional named image/document assets. */
export interface Representation {
  state: DecisionText
  assets?: Record<string, DecisionAsset>
}

/** Either plain text/JSON state or a `{ state, assets? }` representation. */
export type Item = DecisionText | Representation

/** Turns a domain value `T` into what the decision model sees. */
export type Represent<T> = (item: T, index: number) => Item | Promise<Item>

/** Accounting of valid, refused, and malformed samples for one question. */
export interface SampleStats {
  requested: number
  valid: number
  refused: number
  malformed: number
}

/** Shared request options accepted by primitives and combinators. */
export interface DecideOptions {
  decide: Decide
  model?: string
  /** Number of parallel samples to average to smooth ~0.04 stochastic jitter. Default `1`. */
  samples?: number
  /** Extra replacement calls when a sample is refused or malformed. Default `0`. */
  retries?: number
  /** Max concurrent `decide` calls. Default `8`. */
  parallel?: number
  signal?: AbortSignal
  referenceDate?: string
  provider?: Record<string, unknown>
}
