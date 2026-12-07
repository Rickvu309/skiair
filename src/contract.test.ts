import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { git, project, run } from "./fixture.ts"
import { outside } from "./measure.ts"

const adapter = `
import { readFileSync } from "node:fs"
const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"))
const units = [{ id: "c/one" }, { id: "c/two" }, { id: "c/three" }]
export default {
  adapter: {
    units: async () => units,
    looks: () => ["wide", "standard"].flatMap((id) => [{ id }, ...read("cases.json").map((name) => ({ id, case: name }))]),
    draw: async (unit, look) => ({
      data: { unit: unit.id, look: look.id, case: look.case ?? null, value: unit.id === "c/one" ? read("value.json") : 0 },
    }),
    reach: async (files) => (files.every((file) => file === "value.json") ? ["c/one", "c/two"] : undefined),
  },
}
`

const caseProject = (): string =>
  project({ "skiair.config.mjs": adapter, "cases.json": JSON.stringify(["stacked", "grouped"]), "value.json": "1" })

const gold = (dir: string, unit: string): { looks?: Record<string, { data: string }>; cases?: Record<string, Record<string, { data: string }>> } =>
  JSON.parse(readFileSync(path.join(dir, "skiair", `${unit}.gold.json`), "utf8")) as never

describe("the contract", () => {
  it("keeps cases apart in the gold file, by case and then look", async () => {
    const dir = caseProject()
    expect((await run(dir, "list")).out).toMatch(/^c\/one +wide, standard  cases: stacked, grouped$/m)
    expect((await run(dir, "accept", "--all")).code).toBe(0)
    const file = gold(dir, "c/one")
    expect(Object.keys(file.looks ?? {})).toEqual(["standard", "wide"])
    expect(Object.keys(file.cases ?? {})).toEqual(["grouped", "stacked"])
    expect(Object.keys(file.cases?.["stacked"] ?? {})).toEqual(["standard", "wide"])
    expect((await run(dir, "check")).out).toBe("18 drawings in 3 units: all same as gold")
  })

  it("addresses one case with --case and accepts only it", async () => {
    const dir = caseProject()
    await run(dir, "accept", "--all")
    writeFileSync(path.join(dir, "value.json"), "2")
    const checked = await run(dir, "check", "c/one")
    expect(checked.out).toMatch(/^changed {2}c\/one {2}wide {6}stacked$/m)
    expect(checked.out).toMatch(/^changed {2}c\/one {2}wide$/m)
    const shown = await run(dir, "show", "c/one", "--case", "stacked", "--look", "wide")
    expect(shown.out.split("\n")[0]).toMatch(/^c\/one {2}wide {2}stacked {2}changed {2}sha256:/)
    expect(shown.out).toContain("  value: 1 -> 2")
    expect(shown.out).toContain('make it gold: skiair accept c/one --look wide --case stacked')
    await run(dir, "accept", "c/one", "--case", "stacked")
    const after = await run(dir, "check", "c/one")
    expect(after.out).toContain("2 same, 4 changed")
    expect(after.out).not.toContain("stacked")
  })

  it("reports a case the adapter no longer draws as gone", async () => {
    const dir = caseProject()
    await run(dir, "accept", "--all")
    writeFileSync(path.join(dir, "cases.json"), JSON.stringify(["stacked"]))
    expect((await run(dir, "check", "c/two")).out).toContain("gone  c/two  standard  grouped")
    await run(dir, "accept", "c/two")
    expect(Object.keys(gold(dir, "c/two").cases ?? {})).toEqual(["stacked"])
  })

  it("gives the same answer on one thread and on several", async () => {
    const dir = caseProject()
    await run(dir, "accept", "c/two")
    writeFileSync(path.join(dir, "value.json"), "3")
    const one = await run(dir, "check", "--jobs", "1", "--json")
    const four = await run(dir, "check", "--jobs", "4", "--json")
    expect(four).toEqual(one)
    expect(four.code).toBe(1)
    expect((await run(dir, "check", "--jobs", "0")).code).toBe(2)
  })

  it("awaits reach and says how many of the units it named changed", async () => {
    const dir = caseProject()
    await run(dir, "accept", "--all")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    writeFileSync(path.join(dir, "value.json"), "4")
    const checked = await run(dir, "check", "--changed")
    expect(checked.out).toContain("12 drawings in 2 units: 6 same, 6 changed")
    expect(checked.out).toContain("reach named 2 units; 1 of them changed")
    writeFileSync(path.join(dir, "cases.json"), JSON.stringify(["stacked", "grouped"]) + "\n")
    expect((await run(dir, "check", "--changed")).out).toContain("reach gave no list for these files, so every unit was checked")
  })

  it("keeps the cache within its bound, oldest first", async () => {
    const big = `
import { createHash } from "node:crypto"
const noise = (seed) => { let h = seed, out = ""; for (let i = 0; i < 12000; i++) { h = createHash("sha256").update(h).digest("hex"); out += h } return out }
export default {
  adapter: { units: () => [{ id: "a" }, { id: "b" }, { id: "c" }], looks: () => [{ id: "x" }], draw: (unit) => ({ data: noise(unit.id) }) },
  cacheMegabytes: 1,
}
`
    const dir = project({ "skiair.config.mjs": big })
    await run(dir, "check")
    const cache = path.join(dir, ".skiair", "cache")
    const files = readdirSync(cache)
    expect(files.reduce((sum, file) => sum + statSync(path.join(cache, file)).size, 0)).toBeLessThanOrEqual(1024 * 1024)
  })
})

describe("a limit on a measure", () => {
  it("applies to every value of a list and names the ones outside it", () => {
    const measure = { id: "bar-gap", what: "gap between bars", min: 4, max: 12 }
    expect(outside(measure, 8)).toEqual([])
    expect(outside(measure, 2)).toEqual([0])
    expect(outside(measure, [4, 13, 8, 3])).toEqual([1, 3])
    expect(outside(measure, [])).toEqual([])
    expect(outside({ id: "any", what: "no limits" }, [1e9])).toEqual([])
  })
})
