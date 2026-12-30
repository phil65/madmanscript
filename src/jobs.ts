/** Where the programs of a graph run: in this thread, or in workers. A job and what comes of it are plain texts and data. */
import { CodeError, type Signal } from './code.js'
import { type FileOptions, type OpenFile, openFile } from './file.js'
import type { OptionValues } from './options.js'

/** One program, mostly with one input: all it takes to run it anywhere. */
export interface Job {
  /** The file. */
  text: string
  /** `input` is JSON, and so is what comes back: it is the same whether it was handed over, kept, or made right here. */
  items: readonly { input: string; seed: string }[]
  set: OptionValues
  timeout: number
  most: number
}
/** An `AbortSignal`, as `Signal` is one. */
export interface Cancel extends Signal {
  readonly reason: unknown
  addEventListener(type: 'abort', listener: () => void): void
  removeEventListener(type: 'abort', listener: () => void): void
}
export interface Runner {
  /** How many jobs it is given at a time. */
  readonly atOnce: number
  /** A result for each item. Fails with what a single one fails with; for several nothing may come back, then they come singly. */
  run(job: Job, signal?: Cancel): Promise<string[] | undefined>
}
/** What can't be sent to a worker: there `serveJobs` is given the same. */
export type HostOptions = Pick<FileOptions, 'functions' | 'kinds' | 'refuse'>

/** Lets so many through at once, the others in the order they came. Who is cancelled waits no longer. */
export function gate(most: number) {
  let free = most
  const waiting: (() => void)[] = []
  return async <T>(work: () => Promise<T>, signal?: Cancel): Promise<T> => {
    signal?.throwIfAborted()
    if (free) free--
    else
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal?.removeEventListener('abort', stop)
          resolve()
        }
        const stop = () => {
          signal!.removeEventListener('abort', stop)
          waiting.splice(waiting.indexOf(go), 1)
          reject(signal!.reason)
        }
        waiting.push(go)
        signal?.addEventListener('abort', stop)
      })
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else free++
    }
  }
}

/** Files that stay open: reading one takes longer than a small run of it. */
const OPEN = 50
export type Opener = (text: string, limits: { timeout: number; most: number }) => Promise<OpenFile>
export function opener(host: HostOptions): Opener {
  const open = new Map<string, Promise<OpenFile>>()
  return (text, { timeout, most }) => {
    const key = `${timeout} ${most} ${text}`
    const known = open.get(key)
    if (known) return known
    if (open.size >= OPEN) open.delete(open.keys().next().value!)
    const file = openFile(text, { ...host, timeout, most })
    open.set(key, file)
    return file
  }
}

async function runJob(open: Opener, { text, items, set, ...limits }: Job, signal?: Signal) {
  const file = await open(text, limits)
  const options = { set, ...(signal && { signal }) }
  const all = items.map(({ input, seed }) => ({ input: JSON.parse(input) as unknown, seed }))
  const [first] = all
  const made =
    all.length === 1
      ? [await file.make(first!.input, { ...options, seed: first!.seed })]
      : await file.together(all, options)
  return made?.map((one) => JSON.stringify(one) ?? 'null')
}

/** One after the other: programs in one thread take turns, and each would use up the time of the others. */
export function here(open: Opener): Runner {
  const turn = gate(1)
  return { atOnce: 1, run: (job, signal) => turn(() => runJob(open, job, signal), signal) }
}

/** A `Worker`, written out like `Signal`. */
export interface WorkerLike {
  postMessage(message: unknown): void
  terminate(): unknown
  addEventListener(type: string, listener: (event: unknown) => void): void
  removeEventListener(type: string, listener: (event: unknown) => void): void
}
export interface WorkersOptions {
  /** How many there are at most; each is started when there is work for it. */
  size?: number
  /** Milliseconds beyond the time limits of a job after which its worker is ended: a function of the host may hang, too. */
  grace?: number
}
type Reply =
  | { ready: true }
  | { result: string[] | undefined }
  | { error: { message: string; line?: number; kind: CodeError['kind'] } }

/** Workers whose module calls `serveJobs`. They stay until `close`. */
export function workers(
  start: () => WorkerLike,
  { size = 4, grace = 2000 }: WorkersOptions = {},
): Runner & { close(): void } {
  const turn = gate(size)
  const idle: WorkerLike[] = []
  const busy = new Set<(why: unknown) => void>()
  let closed = false

  /** Sends something and waits for one answer. A worker that gives none is ended, and another one takes its place. */
  const ask = (worker: WorkerLike, job: Job | undefined, limit: number, signal?: Cancel) =>
    new Promise<string[] | undefined>((resolve, reject) => {
      const over = () => {
        clearTimeout(timer)
        busy.delete(end)
        worker.removeEventListener('message', onMessage)
        worker.removeEventListener('error', onError)
        signal?.removeEventListener('abort', onAbort)
      }
      const end = (why: unknown) => {
        over()
        worker.terminate()
        reject(why)
      }
      const onMessage = (event: unknown) => {
        const { data } = event as { data: Reply }
        over()
        if ('error' in data) {
          idle.push(worker)
          return reject(new CodeError(data.error.message, data.error.line, data.error.kind))
        }
        if ('result' in data) idle.push(worker)
        resolve('result' in data ? data.result : undefined)
      }
      const onError = (event: unknown) => {
        const { message = 'nobody knows why' } = event as { message?: string }
        end(new CodeError(`its worker failed: ${message}`, undefined, 'run'))
      }
      const onAbort = () => end(signal!.reason)
      const late = job ? 'it hangs: its worker was ended' : 'the worker never started: its module must call serveJobs()'
      const timer = setTimeout(() => end(new CodeError(late, undefined, 'endless')), limit)
      busy.add(end)
      worker.addEventListener('message', onMessage)
      worker.addEventListener('error', onError)
      signal?.addEventListener('abort', onAbort)
      // It may have happened since the worker was ready.
      if (signal?.aborted) end(signal.reason)
      else if (closed) end(new Error('the workers are closed'))
      else if (job) worker.postMessage(job)
    })

  return {
    atOnce: size,
    run: (job, signal) =>
      turn(async () => {
        if (closed) throw new Error('the workers are closed')
        let worker = idle.pop()
        if (!worker) {
          worker = start()
          await ask(worker, undefined, 10_000 + grace, signal)
        }
        // The first job of a file reads it, too, and both have the time of a run.
        return ask(worker, job, 3 * job.timeout + grace, signal)
      }, signal),
    close: () => {
      closed = true
      for (const end of busy) end(new Error('the workers were closed'))
      for (const worker of idle.splice(0)) worker.terminate()
    },
  }
}

/** Called once by the module of a worker, with what the host lets programs call. */
export function serveJobs(host: HostOptions = {}): void {
  const scope = globalThis as unknown as WorkerLike
  const open = opener(host)
  scope.addEventListener('message', async (event) => {
    let reply: Reply
    try {
      reply = { result: await runJob(open, (event as { data: Job }).data) }
    } catch (error) {
      const { message, line, kind } =
        error instanceof CodeError ? error : new CodeError(String(error), undefined, 'run')
      reply = { error: { message, kind, ...(line !== undefined && { line }) } }
    }
    scope.postMessage(reply)
  })
  scope.postMessage({ ready: true } satisfies Reply)
}
