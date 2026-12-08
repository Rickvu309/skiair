import { keepData, keepImage } from "./cache.ts"
import { canonical, digestOf, type Digest } from "./digest.ts"
import { inRoot } from "./reads.ts"
import type { Adapter, Finding, Look, Measures, Places, Unit } from "./types.ts"

export type Want = { readonly data: boolean; readonly images: "none" | "all" | "unless-same"; readonly measures?: boolean; readonly places?: boolean }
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
      readonly reads?: readonly string[]
      readonly checked?: readonly string[]
      readonly places?: Places
    }
  | { readonly error: string }

export const defaultSeconds = 10

const texts = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((each) => typeof each === "string")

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
    const reads: unknown = drawing.reads
    if (reads !== undefined && (!Array.isArray(reads) || reads.some((file) => typeof file !== "string" || file === ""))) {
      throw new Error(`draw gave reads ${JSON.stringify(reads)}; reads is a list of the files the drawing read, relative to the root, or left out`)
    }
    const checked: unknown = drawing.checked
    if (checked !== undefined && !texts(checked)) throw new Error(`draw gave checked ${JSON.stringify(checked)}; checked is a list of the finding codes the drawing checked, or left out`)
    const text = canonical(drawing.data)
    const digest = digestOf(text)
    let warning: string | undefined
    const warn = (line: string): void => void (warning ??= line)
    const wroteData = keepData(root, digest, text, warn)
    const paint = task.want.images === "all" || (task.want.images === "unless-same" && digest !== task.gold)
    const image = paint ? await within(async () => await drawing.image?.(), "image", limit) : undefined
    const wroteImage = image !== undefined && keepImage(root, digest, image, warn)
    const measures = task.want.measures === true ? await within(async () => await drawing.measures?.(), "measures", limit) : undefined
    const places = task.want.places === true ? await within(async () => await drawing.places?.(), "places", limit) : undefined
    if (places !== undefined && (typeof places !== "object" || places === null || (places.layers !== undefined && !texts(places.layers)) || (places.texts !== undefined && !texts(places.texts)))) {
      throw new Error("places() must return { layers, texts }, each a list of text or left out")
    }
    return {
      digest,
      wrote: wroteData || wroteImage,
      findings: (drawing.findings ?? []).map(plainFinding),
      ...(task.want.data ? { text } : {}),
      ...(image === undefined ? {} : { image }),
      ...(warning === undefined ? {} : { warning }),
      ...(measures === undefined ? {} : { measures }),
      ...(reads === undefined ? {} : { reads: (reads as string[]).map((file) => inRoot(root, file)) }),
      ...(checked === undefined ? {} : { checked: [...(checked as string[])] }),
      ...(places === undefined ? {} : { places: { ...(places.layers === undefined ? {} : { layers: [...places.layers] }), ...(places.texts === undefined ? {} : { texts: [...places.texts] }) } }),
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
