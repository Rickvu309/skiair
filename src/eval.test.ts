import { writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { exampleDir, project, run } from "./fixture.ts"

const badgeCard = JSON.stringify({
  job: "A count or state beside a name.",
  rules: [{ id: "label-reads", rule: "Can the label be read at a glance against the fill?" }],
  measures: [
    { id: "label-room", what: "Room left beside the label", min: 16, unit: "px" },
    { id: "corners", what: "Radius of each corner", max: 12, unit: "px" },
  ],
})

describe("eval's cheap stages", () => {
  it("passes a unit, says which have no card, and stops a unit at its findings", async () => {
    const chip = { kind: "component", label: "Quarterly revenue", width: 96, height: 28, radius: 6, looks: { light: { page: "#ffffff", fill: "#f1f5f9", text: "#0f172a" }, dark: { page: "#0b1120", fill: "#1e293b", text: "#e2e8f0" } } }
    const dir = project({ "units/chip.json": JSON.stringify(chip) }, exampleDir)
    const result = await run(dir, "eval", "shapes/*")
    expect(result.code).toBe(1)
    expect(result.out).toContain("shapes/badge   no card")
    expect(result.out).toContain("shapes/button  passed   2 looks: no findings, 2 measures within limits, 1 rule settled by measures")
    expect(result.out).toContain("shapes/chip  light  findings  overflow  label needs 119px, the box gives 72px (at label)")
    expect(result.out).toContain("ready for judges: shapes/button (2 rules to ask in 2 looks)")
    expect(result.out).toContain("fix them, then run: skiair eval shapes/chip")
  })

  it("stops a unit at a measure out of its limit, with the value and the limit", async () => {
    const dir = project({ "cards/badge.json": badgeCard }, exampleDir)
    const result = await run(dir, "eval", "shapes/badge")
    expect(result.code).toBe(1)
    expect(result.out.split("\n")).toEqual([
      "shapes/badge  light  measures  label-room = 11 px, below the limit min 16",
      "shapes/badge  dark   measures  label-room = 11 px, below the limit min 16",
      "fix them, then run: skiair eval shapes/badge",
    ])
  })

  it("names each value of a list measure that is outside", async () => {
    const card = JSON.stringify({ job: "x", rules: [], measures: [{ id: "corners", what: "radius", min: 4, max: 10, unit: "px" }] })
    const dir = project({ "cards/badge.json": card }, exampleDir)
    const result = await run(dir, "eval", "shapes/badge", "--look", "dark", "--json")
    expect(result.code).toBe(1)
    const [unit] = JSON.parse(result.out).units
    expect(unit.stage).toBe("measures")
    expect(unit.looks[0].breaks.map((each: { index: number }) => each.index)).toEqual([0, 1, 2, 3])
    const text = await run(dir, "eval", "shapes/badge", "--look", "dark")
    expect(text.out).toContain("corners[3] = 12 px, above the limit min 4, max 10")
  })

  it("fails a measure the drawing does not return, and a rule settled by a measure the card lacks", async () => {
    const missing = JSON.stringify({ job: "x", rules: [], measures: [{ id: "contrast", what: "contrast", min: 4.5 }] })
    const dir = project({ "cards/badge.json": missing }, exampleDir)
    const unmeasured = await run(dir, "eval", "shapes/badge", "--look", "light")
    expect(unmeasured.out).toContain("contrast not measured: the drawing's measures() returns no contrast; limit min 4.5")
    const unsettled = JSON.stringify({ job: "x", rules: [{ id: "a", rule: "a?", settledBy: "gone" }], measures: [] })
    const other = project({ "cards/badge.json": unsettled }, exampleDir)
    const result = await run(other, "eval", "shapes/badge")
    expect(result.code).toBe(2)
    expect(result.err).toBe("unit shapes/badge: the card's rules[a].settledBy names the measure gone, which the card does not have; name a measure on the card, or a finding as finding:<code>")
  })

  it("passes when every unit has no card, and needs units or --changed", async () => {
    const dir = project({}, exampleDir)
    const none = await run(dir, "eval", "shapes/badge")
    expect(none.code).toBe(0)
    expect(none.out).toBe("shapes/badge  no card")
    const usage = await run(dir, "eval")
    expect(usage.code).toBe(2)
    expect(usage.err).toContain("eval needs unit ids or globs, or --changed")
  })

  it("evaluates only the units a change reaches", async () => {
    const dir = project({}, exampleDir)
    expect((await run(dir, "eval", "--changed")).out).toBe("no unit to evaluate")
    writeFileSync(path.join(dir, "cards", "badge.json"), badgeCard)
    const reached = await run(dir, "eval", "--changed")
    expect(reached.out).toContain("shapes/badge  light  measures  label-room = 11 px")
    expect(reached.out).not.toContain("shapes/button")
  })
})
