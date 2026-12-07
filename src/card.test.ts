import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { project, run } from "./fixture.ts"

const png = path.join(import.meta.dirname, "png.ts")

const config = `import { readFileSync } from "node:fs"
import { encodePng } from ${JSON.stringify(pathToFileURL(png).href)}
const image = async () => { const rgba = new Uint8Array(64); for (let i = 0; i < 16; i++) rgba.set([200, 20, 20, 255], i * 4); return encodePng({ width: 4, height: 4, rgba }) }
const judge = (id, vendor, loop) => ({ id, vendor, loop, run: async (batch) => {
  const out = {}
  for (const ask of batch.asks) (out[ask.image] ??= {})[ask.rule] = { answer: "yes", evidence: id + " sees " + ask.image + " meet " + ask.rule + " here" }
  return out
} })
export default { judges: [judge("a", "v1", true), judge("b", "v2"), judge("c", "v3")], heldShare: 0,
  adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }], draw: () => ({ data: { c: 1 }, image, measures: () => ({ m: 5 }) }),
    card: () => JSON.parse(readFileSync(new URL("card.json", import.meta.url), "utf8")) } }
`

const tuned = `import { readFileSync } from "node:fs"
import base from "./base.mjs"
const tune = JSON.parse(readFileSync(new URL("tune.json", import.meta.url), "utf8"))
const set = (target, key, value) => { if (value === "drop") delete target[key]; else target[key] = value }
const config = { ...base, adapter: { ...base.adapter }, judges: base.judges.map((judge) => ({ ...judge })) }
for (const [key, value] of Object.entries(tune.top ?? {})) set(config, key, value)
for (const [key, value] of Object.entries(tune.adapter ?? {})) set(config.adapter, key, value)
for (const [key, value] of Object.entries(tune.judge ?? {})) for (const judge of config.judges ?? []) set(judge, key, value)
export default config
`

const good = { job: "A red square.", rules: [{ id: "r1", rule: "Is it red?" }], measures: [{ id: "m", what: "size", min: 1, max: 9, unit: "px" }] }

const setup = (card: unknown): string => project({ "skiair.config.mjs": config, "card.json": JSON.stringify(card), ".gitignore": ".skiair\n" })

const outcome = async (dir: string, command: string): Promise<{ code: number; out: string }> => {
  const result = await run(dir, command, "u")
  return { code: result.code, out: result.out.replaceAll(/\d{4}-\d\d-\d\d/g, "date") }
}

describe("a card's optional fields", { timeout: 30_000 }, () => {
  it("reads null as left out, in eval, accept and check", async () => {
    const plain = setup({ ...good, measures: [{ id: "m", what: "size", min: 1 }] })
    const nulls = setup({
      ...good,
      context: null,
      rules: [{ ...good.rules[0], when: null, settledBy: null }],
      measures: [{ id: "m", what: "size", min: 1, max: null, unit: null }],
    })
    for (const command of ["eval", "accept", "check"]) {
      const [left, right] = [await outcome(plain, command), await outcome(nulls, command)]
      expect(right, command).toEqual(left)
      expect(right.code, `${command}: ${right.out}`).toBe(0)
    }
  })

  const wrong: readonly [string, unknown, string][] = [
    ["job", { ...good, job: "  " }, "job"],
    ["job", { ...good, job: 5 }, "job"],
    ["context", { ...good, context: 5 }, "context"],
    ["context", { ...good, context: "" }, "context"],
    ["rules", { ...good, rules: null }, "rules"],
    ["rules[0]", { ...good, rules: [null] }, "rules[0]"],
    ["rule id", { ...good, rules: [{ id: 5, rule: "Is it red?" }] }, "rules[0].id"],
    ["rule text", { ...good, rules: [{ id: "r1", rule: "" }] }, "rules[r1].rule"],
    ["when", { ...good, rules: [{ id: "r1", rule: "Is it red?", when: 5 }] }, "rules[r1].when"],
    ["when", { ...good, rules: [{ id: "r1", rule: "Is it red?", when: " " }] }, "rules[r1].when"],
    ["settledBy", { ...good, rules: [{ id: "r1", rule: "Is it red?", settledBy: [] }] }, "rules[r1].settledBy"],
    ["settledBy", { ...good, rules: [{ id: "r1", rule: "Is it red?", settledBy: "gone" }] }, "rules[r1].settledBy"],
    ["rule ids", { ...good, rules: [...good.rules, ...good.rules] }, "rules[r1]"],
    ["measures", { ...good, measures: null }, "measures"],
    ["min", { ...good, measures: [{ id: "m", what: "size", min: "1" }] }, "measures[m].min"],
    ["max", { ...good, measures: [{ id: "m", what: "size", max: {} }] }, "measures[m].max"],
    ["unit", { ...good, measures: [{ id: "m", what: "size", unit: 5 }] }, "measures[m].unit"],
    ["what", { ...good, measures: [{ id: "m", what: 5 }] }, "measures[m].what"],
    ["limits", { ...good, measures: [{ id: "m", what: "size", min: 9, max: 1 }] }, "measures[m]"],
    ["measure ids", { ...good, measures: [...good.measures, ...good.measures] }, "measures[m]"],
    ["card", "a card", "value"],
  ]

  it.each(wrong)("refuses a card whose %s is wrong as a setup error naming the unit and the field", async (_name, card, field) => {
    const dir = setup(card)
    for (const command of ["eval", "accept"]) {
      const result = await run(dir, command, "u")
      expect(result.code, `${command}: ${result.out}\n${result.err}`).toBe(2)
      expect(result.err.split("\n")).toHaveLength(1)
      expect(result.err).toContain(`unit u: the card's ${field} `)
      const json = await run(dir, command, "u", "--json")
      expect(json.code).toBe(2)
      expect(JSON.parse(json.out)).toEqual({ error: result.err })
    }
  })
})

type Tune = { readonly top?: Record<string, unknown>; readonly adapter?: Record<string, unknown>; readonly judge?: Record<string, unknown> }

describe("a config's optional fields", { timeout: 60_000 }, () => {
  const tunedDir = (tune: Tune): string =>
    project({ "base.mjs": config, "skiair.config.mjs": tuned, "tune.json": JSON.stringify(tune), "card.json": JSON.stringify(good), ".gitignore": ".skiair\n" })

  const fields: readonly [keyof Tune, string, unknown, unknown][] = [
    ["top", "judges", [], 5],
    ["top", "minVendors", 2, "two"],
    ["top", "heldShare", 0, "none"],
    ["top", "plants", [], "none"],
    ["top", "concurrency", 4, 0],
    ["top", "jobs", 2, ""],
    ["top", "cacheMegabytes", 64, -1],
    ["top", "timeoutSeconds", 10, 0],
    ["top", "gold", ["skiair/**/*.gold.json"], []],
    ["adapter", "goldPath", "drop", "skiair/u.json"],
    ["adapter", "card", "drop", "card.json"],
    ["adapter", "reach", "drop", true],
    ["judge", "maxImages", 4, 0],
    ["judge", "loop", "drop", "yes"],
    ["judge", "compare", "drop", 1],
  ]

  it.each(fields)("reads %s.%s null as left out, and refuses a wrong type or an empty value in one line", async (where, key, absentAs, wrong) => {
    const evaluated = async (tune: Tune): Promise<string> => {
      const dir = tunedDir(tune)
      const result = await run(dir, "eval", "u")
      return `${String(result.code)}\n${result.out}\n${result.err}`.replaceAll(dir, "<dir>")
    }
    expect(await evaluated({ [where]: { [key]: null } }), key).toBe(await evaluated({ [where]: { [key]: "drop" } }))
    if (absentAs !== "drop") expect((await run(tunedDir({ [where]: { [key]: absentAs } }), "eval", "u")).code, key).not.toBe(2)
    for (const command of ["eval", "accept"]) {
      const refused = await run(tunedDir({ [where]: { [key]: wrong } }), command, "u")
      expect(refused.code, `${command} ${key}: ${refused.out}\n${refused.err}`).toBe(2)
      expect(refused.err.split("\n")).toHaveLength(1)
      expect(refused.err).toContain(key)
    }
  })
})
