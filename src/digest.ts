import { createHash } from "node:crypto"

export type Digest = `sha256:${string}`

const where = (at: readonly (string | number)[]): string =>
  at.map((key) => (typeof key === "number" ? `[${String(key)}]` : `.${key}`)).join("").replace(/^\./, "") || "the top"

const fail = (at: readonly (string | number)[], what: string): never => {
  throw new Error(`drawing data is not JSON at ${where(at)}: ${what}`)
}

const kindOf = (value: object): string => (value.constructor as { name?: unknown } | undefined)?.name?.toString() || "an object that is not plain"

const tidy = (value: unknown, at: (string | number)[]): unknown => {
  if (value === null) return value
  switch (typeof value) {
    case "string":
    case "boolean":
      return value
    case "number":
      if (!Number.isFinite(value)) fail(at, String(value))
      return value === 0 ? 0 : value
    case "object":
      break
    default:
      fail(at, typeof value)
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) fail(at, kindOf(value))
    const out: unknown[] = new Array<unknown>(value.length)
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index]
      at.push(index)
      out[index] = item === undefined ? null : tidy(item, at)
      at.pop()
    }
    return out
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) fail(at, kindOf(value as object))
  const record = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    const item = record[key]
    if (item === undefined) continue
    at.push(key)
    if (key === "__proto__") Object.defineProperty(out, key, { value: tidy(item, at), enumerable: true, writable: true, configurable: true })
    else out[key] = tidy(item, at)
    at.pop()
  }
  return out
}

type Frame = { readonly value: object; readonly keys: readonly string[] | undefined; index: number }

const plainObject = (value: object, at: readonly (string | number)[]): void => {
  const prototype: unknown = Object.getPrototypeOf(value)
  if (Array.isArray(value) ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) fail(at, kindOf(value))
}

const stepwise = (data: unknown): string => {
  const parts: string[] = []
  const at: (string | number)[] = []
  const open = new Set<object>()
  const stack: Frame[] = []
  const write = (value: unknown): void => {
    if (value === null || value === undefined) return void parts.push("null")
    switch (typeof value) {
      case "string":
      case "boolean":
        return void parts.push(JSON.stringify(value))
      case "number":
        if (!Number.isFinite(value)) fail(at, String(value))
        return void parts.push(JSON.stringify(value === 0 ? 0 : value))
      case "object":
        break
      default:
        fail(at, typeof value)
    }
    const object = value as object
    plainObject(object, at)
    if (open.has(object)) throw new Error(`drawing data refers to itself at ${where(at)}`)
    open.add(object)
    if (Array.isArray(object)) {
      parts.push("[")
      stack.push({ value: object, keys: undefined, index: 0 })
    } else {
      const record = object as Record<string, unknown>
      parts.push("{")
      stack.push({ value: object, keys: Object.keys(record).filter((key) => record[key] !== undefined).sort(), index: 0 })
    }
    at.push("")
  }
  write(data)
  for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
    const length = frame.keys === undefined ? (frame.value as unknown[]).length : frame.keys.length
    if (frame.index >= length) {
      at.pop()
      parts.push(frame.keys === undefined ? "]" : "}")
      open.delete(frame.value)
      stack.pop()
      continue
    }
    const index = frame.index++
    if (index > 0) parts.push(",")
    const key = frame.keys === undefined ? index : (frame.keys[index] as string)
    if (typeof key === "string") parts.push(`${JSON.stringify(key)}:`)
    at[at.length - 1] = key
    write((frame.value as Record<string | number, unknown>)[key])
  }
  return parts.join("")
}

export const canonical = (data: unknown): string => {
  try {
    return JSON.stringify(tidy(data, []))
  } catch (error) {
    if (error instanceof RangeError) return stepwise(data)
    throw error
  }
}

export const digestOf = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`

export const digest = (data: unknown): Digest => digestOf(canonical(data))
