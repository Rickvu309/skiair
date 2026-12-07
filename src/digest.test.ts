import { describe, expect, it } from "vitest"
import { canonical, digest } from "./digest.ts"

describe("digest", () => {
  it("ignores key order and whitespace", () => {
    const parsed = JSON.parse('{ "b": [1, {"y": 2, "x": 1}],\n  "a": "t" }') as unknown
    expect(digest(parsed)).toBe(digest({ a: "t", b: [1, { x: 1, y: 2 }] }))
  })

  it("writes numbers one way", () => {
    expect(canonical([1.0, -0, 1e21, 0.1 + 0.2, 1e-7])).toBe("[1,0,1e+21,0.30000000000000004,1e-7]")
    expect(digest({ a: 1 })).toBe(digest({ a: 1.0 }))
  })

  it("orders integer keys the same whatever order they came in", () => {
    expect(canonical({ b: 1, "10": 2, a: 3, "9": 4 })).toBe(canonical({ "9": 4, a: 3, "10": 2, b: 1 }))
  })

  it("drops undefined properties the way JSON does", () => {
    expect(digest({ a: 1, b: undefined })).toBe(digest({ a: 1 }))
    expect(canonical([undefined])).toBe("[null]")
  })

  it("changes with every kind of difference", () => {
    const base = { a: 1, b: "x", c: [1, 2], d: { e: true }, f: null }
    const variants: unknown[] = [
      { ...base, a: 2 },
      { ...base, b: "y" },
      { ...base, c: [2, 1] },
      { ...base, c: [1, 2, 3] },
      { ...base, d: { e: false } },
      { ...base, f: 0 },
      { ...base, g: 1 },
      { a: 1, b: "x", c: [1, 2], d: { e: true } },
      { ...base, a: "1" },
      { ...base, d: { E: true } },
      [base],
    ]
    const digests = new Set([base, ...variants].map(digest))
    expect(digests.size).toBe(variants.length + 1)
  })

  it("keeps strings and keys apart from their neighbours", () => {
    expect(digest({ a: "b,c" })).not.toBe(digest({ a: "b", c: undefined }))
    expect(digest(["a", "b"])).not.toBe(digest(["a,b"]))
    expect(digest({ "a.b": 1 })).not.toBe(digest({ a: { b: 1 } }))
  })

  it("refuses values JSON cannot hold, naming where", () => {
    expect(() => digest({ a: [1, Number.NaN] })).toThrow("drawing data is not JSON at a[1]: NaN")
    expect(() => digest({ f: () => 1 })).toThrow("at f: function")
    expect(() => digest(10n)).toThrow("at the top: bigint")
  })

  it("refuses objects that are not plain JSON, naming where", () => {
    class Point {
      readonly x = 1
    }
    const refused: [unknown, string][] = [
      [{ series: new Map([["a", 1]]) }, "at series: Map"],
      [{ s: [new Set([1])] }, "at s[0]: Set"],
      [new Uint8Array([1]).buffer, "at the top: ArrayBuffer"],
      [new Float32Array([0.5]), "at the top: Float32Array"],
      [{ n: new Number(1) }, "at n: Number"],
      [{ e: new Error("a") }, "at e: Error"],
      [{ p: new Point() }, "at p: Point"],
      [{ d: new Date(0) }, "at d: Date"],
    ]
    for (const [data, where] of refused) expect(() => digest(data), where).toThrow(`drawing data is not JSON ${where}`)
  })

  it("names where data refers to itself, and keeps data that is only deep", () => {
    const layer: Record<string, unknown> = { v: 1 }
    layer["self"] = layer
    expect(() => canonical({ layers: [layer] })).toThrow("drawing data refers to itself at layers[0].self")
    const shared = { v: 1 }
    expect(canonical({ a: shared, b: [shared] })).toBe('{"a":{"v":1},"b":[{"v":1}]}')
    let deep: unknown = { end: true, gone: undefined, list: [undefined, -0, "x"] }
    for (let index = 0; index < 20_000; index++) deep = index % 2 === 0 ? { n: deep } : [deep]
    const text = canonical(deep)
    const inner = '{"end":true,"list":[null,0,"x"]}'
    expect(text).toBe(`${Array.from({ length: 20_000 }, (_, index) => (index % 2 === 0 ? '{"n":' : "[")).reverse().join("")}${inner}${Array.from({ length: 20_000 }, (_, index) => (index % 2 === 0 ? "}" : "]")).join("")}`)
    expect(digest(deep)).toMatch(/^sha256:/)
  })

  it("keeps every key name, __proto__ and constructor included", () => {
    expect(digest(JSON.parse('{"__proto__":{"a":1}}'))).not.toBe(digest(JSON.parse('{"__proto__":{"a":2}}')))
    expect(digest(JSON.parse('{"__proto__":1,"k":0}'))).not.toBe(digest({ k: 0 }))
    const both = JSON.parse('{"k":0,"__proto__":1,"constructor":2}') as unknown
    expect(digest(both)).toBe(digest(JSON.parse('{"constructor":2,"__proto__":1,"k":0}')))
    expect(digest(both)).not.toBe(digest(JSON.parse('{"k":0,"__proto__":1}')))
    expect(digest(Object.assign(Object.create(null) as object, { b: 1, a: 2 }))).toBe(digest({ a: 2, b: 1 }))
  })
})
