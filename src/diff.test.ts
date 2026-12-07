import { describe, expect, it } from "vitest"
import { changes } from "./diff.ts"

describe("changes", () => {
  it("names each changed path with its old and new value", () => {
    expect(changes({ a: { b: 1, c: [1, 2] }, d: "x" }, { a: { b: 2, c: [1, 3, 4] }, d: "x", "e-f": true })).toEqual([
      { path: "a.b", before: 1, after: 2 },
      { path: "a.c[1]", before: 2, after: 3 },
      { path: "a.c[2]", after: 4 },
      { path: '["e-f"]', after: true },
    ])
  })

  it("reports a removed key and a changed kind", () => {
    expect(changes({ a: 1, b: { c: 1 } }, { b: [1] })).toEqual([
      { path: "a", before: 1 },
      { path: "b", before: { c: 1 }, after: [1] },
    ])
  })

  it("finds nothing in equal data", () => {
    expect(changes({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toEqual([])
    expect(changes(1, 2)).toEqual([{ path: "(top)", before: 1, after: 2 }])
  })

  it("sees a removed key whose name an object inherits", () => {
    expect(changes(JSON.parse('{"constructor":1,"keep":0}'), { keep: 0 })).toEqual([{ path: "constructor", before: 1 }])
    expect(changes({ keep: 0 }, JSON.parse('{"toString":1,"keep":0}'))).toEqual([{ path: "toString", after: 1 }])
  })
})
