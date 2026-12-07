import { keepData, keepImage } from "./cache.ts"
import { canonical, digestOf, type Digest } from "./digest.ts"
import type { Adapter, Finding, Look, Measures, Unit } from "./types.ts"

export type Want = { readonly data: boolean; readonly images: "none" | "all" | "unless-same"; readonly measures?: boolean }
export type Task = { readonly unit: Unit; readonly look: Look; readonly gold?: Digest; readonly want: Want }
export type Drawn =
  | {
      readonly digest: Digest
      readonly findings: readonly Finding[]
      readonly wrote: boolean
      readonly text?: string
      readonly image?: Uint8Array
      readonly warning?: string
      readonly measures?: Measures
    }
  | { readonly error: string }

export const defaultSeconds = 10

export const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const plainFinding = ({ code, message, at }: Finding): Finding => ({ code, message, ...(at === undefined ? {} : { at }) })

export const pool = async <T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> => {
  const results: R[] = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

export const within = async <T>(work: () => T | Promise<T>, what: string, limit: number | undefined): Promise<T> => {
  if (limit === undefined) return await work()
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not finish within timeoutSeconds, ${String(limit / 1000)} s`)), limit)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export const drawOne = async (adapter: Adapter, root: string, task: Task, limit?: number): Promise<Drawn> => {
  try {
    const drawing = await within(() => adapter.draw(task.unit, task.look), "draw", limit)
    const text = canonical(drawing.data)
    const digest = digestOf(text)
    let warning: string | undefined
    const warn = (line: string): void => void (warning ??= line)
    const wroteData = keepData(root, digest, text, warn)
    const paint = task.want.images === "all" || (task.want.images === "unless-same" && digest !== task.gold)
    const image = paint ? await within(async () => await drawing.image?.(), "image", limit) : undefined
    const wroteImage = image !== undefined && keepImage(root, digest, image, warn)
    const measures = task.want.measures === true ? await within(async () => await drawing.measures?.(), "measures", limit) : undefined
    return {
      digest,
      wrote: wroteData || wroteImage,
      findings: (drawing.findings ?? []).map(plainFinding),
      ...(task.want.data ? { text } : {}),
      ...(image === undefined ? {} : { image }),
      ...(warning === undefined ? {} : { warning }),
      ...(measures === undefined ? {} : { measures }),
    }
  } catch (error) {
    return { error: message(error) }
  }
}

export const drawChunk = (
  adapter: Adapter,
  root: string,
  tasks: readonly Task[],
  inFlight: number,
  limit?: number,
  each?: () => void,
): Promise<Drawn[]> =>
  pool(tasks, inFlight, async (task) => {
    each?.()
    const drawn = await drawOne(adapter, root, task, limit)
    each?.()
    return drawn
  })
