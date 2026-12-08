import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { exampleDir, project, run } from "./fixture.ts"

const config = (extra = ""): string => `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { adapter as example } from "./adapter.ts"

const here = import.meta.dirname
const read = (name, fallback) => (existsSync(path.join(here, name)) ? JSON.parse(readFileSync(path.join(here, name), "utf8")) : fallback)

const adapter = {
  ...example,
  draw: async (unit, look) => {
    const drawing = await example.draw(unit, look)
    return {
      ...drawing,
      places: () => ({ layers: ["box", "label"], texts: [drawing.data.label.text] }),
      ...read("drawing.json", {}),
    }
  },
}

const fake = (id, vendor) => ({
  id,
  vendor,
  run: async (batch) => {
    appendFileSync(path.join(here, "calls.jsonl"), JSON.stringify({ judge: id, asks: batch.asks.map((ask) => ask.image + " " + ask.rule) }) + "\\n")
    writeFileSync(path.join(here, "brief.md"), batch.brief)
    const wanted = read("verdicts.json", {})[id] ?? {}
    const out = {}
    for (const ask of batch.asks) {
      const given = wanted[ask.rule] ?? { answer: "yes" }
      ;(out[ask.image] ??= {})[ask.rule] = { ...given, evidence: id + " sees " + ask.rule + " " + given.answer + " on " + ask.image }
    }
    return out
  },
})

export default {
  adapter,
  judges: [fake("cheap", "acme"), fake("gate", "globex")],
  heldShare: 0,
  ${extra}
}
`

const setup = (files: Readonly<Record<string, string>> = {}, extra = ""): string => project({ "skiair.config.ts": config(extra), ...files }, exampleDir)

const say = (dir: string, verdicts: unknown): void => writeFileSync(path.join(dir, "verdicts.json"), JSON.stringify(verdicts))

const calls = (dir: string): string[] => {
  const file = path.join(dir, "calls.jsonl")
  if (!existsSync(file)) return []
  const text = readFileSync(file, "utf8")
  writeFileSync(file, "")
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const call = JSON.parse(line) as { judge: string; asks: string[] }
      return `${call.judge} ${String(call.asks.length)}`
    })
}

const book = (dir: string): { answers: Record<string, Record<string, Record<string, Record<string, unknown>>>> } =>
  JSON.parse(readFileSync(path.join(dir, "skiair", "shapes", "button.answers.json"), "utf8"))

const stored = (dir: string, judge: string, rule: string): Record<string, unknown>[] =>
  Object.values(book(dir).answers[judge] ?? {}).flatMap((rules) => Object.values(rules).filter((each) => each["rule"] === rule))

const button = "shapes/button"

describe("when judges split", () => {
  it("counts n/a and yes as agreement", async () => {
    const dir = setup()
    say(dir, { gate: { "dark-edge": { answer: "n/a" } } })
    const accepted = await run(dir, "accept", button)
    expect(accepted.code).toBe(0)
    expect(accepted.out).toContain("judged  shapes/button")
    const shown = await run(dir, "eval", button)
    expect(shown.out).toContain("  yes and n/a agree  dark-edge  cheap (acme) yes, gate (globex) n/a")
  })

  it("keeps a no without a fault kind and a place as a note, which eval and show print and which does not block", async () => {
    const dir = setup()
    say(dir, { gate: { "main-action": { answer: "no" } } })
    const evaluated = await run(dir, "eval", button)
    expect(evaluated.out).toContain("shapes/button  light  3 rules: 3 pass")
    expect(evaluated.out).toContain("  note  main-action")
    expect(evaluated.out).toContain("    gate (globex)  no, a note: names no fault kind and place  gate sees main-action no on image-1")
    expect(stored(dir, "gate", "main-action").map((each) => each["note"])).toEqual(["names no fault kind and place", "names no fault kind and place"])
    const accepted = await run(dir, "accept", button)
    expect(accepted.code).toBe(0)
    expect(accepted.out).toContain("judged  shapes/button  every rule passed with 2 vendors or more; 2 objections kept as notes: skiair eval shapes/button")
    edit(dir, "units/button.json", "Save changes", "Save")
    say(dir, { gate: { "main-action": { answer: "no" } } })
    await run(dir, "eval", button)
    const shown = await run(dir, "show", button, "--look", "light")
    expect(shown.out).toContain("  note  gate  main-action  names no fault kind and place: gate sees main-action no on image-1")
  })

  it("blocks on one no that names a kind from the list and a place the drawing holds", async () => {
    const dir = setup()
    say(dir, { gate: { "label-reads": { answer: "no", fault: { kind: "clipped", at: { text: "Save changes" } } } } })
    const refused = await run(dir, "accept", button)
    expect(refused.code).toBe(1)
    expect(refused.out).toContain('refused  shapes/button  no  light  label-reads: cheap (acme) yes, gate (globex) no: clipped at text "Save changes"; "gate sees label-reads no on image-1"')
    expect(stored(dir, "gate", "label-reads")[0]?.["fault"]).toEqual({ kind: "clipped", at: { text: "Save changes" } })
    const evaluated = await run(dir, "eval", button)
    expect(evaluated.code).toBe(1)
    expect(evaluated.out).toContain('    gate (globex)  no: clipped at text "Save changes"  gate sees label-reads no on image-1')
  })

  it("keeps a no as a note when its kind is not on the list or its place names nothing in the drawing", async () => {
    const dir = setup()
    say(dir, {
      gate: {
        "label-reads": { answer: "no", fault: { kind: "ugly", at: { layer: "label" } } },
        "main-action": { answer: "no", fault: { kind: "overlap", at: { layer: "header" } } },
        "dark-edge": { answer: "no", fault: { kind: "clipped", at: { text: "Cancel" } } },
      },
    })
    const accepted = await run(dir, "accept", button)
    expect(accepted.code).toBe(0)
    expect(stored(dir, "gate", "label-reads")[0]?.["note"]).toBe('names the fault kind "ugly", which is not on the list')
    expect(stored(dir, "gate", "main-action")[0]?.["note"]).toBe('names the layer "header", which the drawing does not hold')
    expect(stored(dir, "gate", "dark-edge")[0]?.["note"]).toBe('quotes the text "Cancel", which the drawing does not show')
  })

  it("blocks on a missing element the drawing does not hold, on a region, and on a kind the card adds", async () => {
    const card = JSON.parse(readFileSync(path.join(exampleDir, "cards", "button.json"), "utf8"))
    const dir = setup({ "cards/button.json": JSON.stringify({ ...card, faults: [{ kind: "wrong-value", what: "a number that disagrees with the data" }] }) })
    say(dir, {
      gate: {
        "label-reads": { answer: "no", fault: { kind: "missing", at: { text: "Cancel" } } },
        "main-action": { answer: "no", fault: { kind: "wrong-value", at: { region: "top left" } } },
        "dark-edge": { answer: "no", fault: { kind: "missing", at: { text: "Save changes" } } },
      },
    })
    const refused = await run(dir, "accept", button)
    expect(refused.code).toBe(1)
    expect(refused.out).toContain('gate (globex) no: missing at text "Cancel"')
    expect(refused.out).toContain('gate (globex) no: wrong-value at region "top left"')
    expect(stored(dir, "gate", "dark-edge")[0]?.["note"]).toBe('says the text "Save changes" is missing, but the drawing shows it')
    expect(readFileSync(path.join(dir, "brief.md"), "utf8")).toContain("wrong-value: a number that disagrees with the data")
  })

  it("tells the judge to name the kind and the place, and that a preference is a note", async () => {
    const dir = setup()
    await run(dir, "eval", button)
    const brief = readFileSync(path.join(dir, "brief.md"), "utf8")
    expect(brief).toContain('"fault": {"kind": "<kind>", "at": {"layer": "<name>"} | {"text": "<words>"} | {"region": "<region>"}}')
    expect(brief).toContain("A preference is a note, not a fault")
    for (const kind of ["clipped", "overlap", "outside", "collision", "low-contrast", "misaligned", "missing"]) expect(brief).toContain(`  - ${kind}: `)
  })
})

describe("a rule a cheap check answers", () => {
  const settled = (by: string): string =>
    JSON.stringify({
      job: "The one action a person takes on a form, such as saving it.",
      rules: [
        { id: "label-reads", rule: "Can the label be read at a glance against the fill?", settledBy: by },
        { id: "main-action", rule: "Does the button read as the main action, stronger than anything beside it?" },
      ],
      measures: [{ id: "label-room", what: "Room left beside the label inside the padding", min: 8, unit: "px" }],
    })

  it("is never put to a judge when it names a finding the drawing checked", async () => {
    const dir = setup({ "cards/button.json": settled("finding:low-contrast"), "drawing.json": JSON.stringify({ checked: ["low-contrast", "overflow"] }) })
    const evaluated = await run(dir, "eval", button)
    expect(evaluated.out).toContain("1 rule settled by checks")
    expect(calls(dir)).toEqual(["cheap 2", "gate 2"])
  })

  it("refuses an accept, with no judge asked, when the finding that settles a rule is present", async () => {
    const found = { checked: ["low-contrast"], findings: [{ code: "low-contrast", message: "the label is 2.1:1 against the fill" }] }
    const dir = setup({ "cards/button.json": settled("finding:low-contrast"), "drawing.json": JSON.stringify(found) })
    const refused = await run(dir, "accept", button)
    expect(refused.code).toBe(1)
    expect(refused.out).toContain("refused  shapes/button  finding  light  low-contrast  the label is 2.1:1 against the fill")
    expect(calls(dir)).toEqual([])
    expect(existsSync(path.join(dir, "skiair", "shapes", "button.gold.json"))).toBe(false)
    const overridden = await run(dir, "accept", button, "--by", "Ana")
    expect(overridden.code).toBe(0)
    expect((await run(dir, "eval", button)).code).toBe(0)
  })

  it("fails the cheap stage when the drawing does not say it ran the named finding", async () => {
    const dir = setup({ "cards/button.json": settled("finding:low-contrast") })
    const evaluated = await run(dir, "eval", button)
    expect(evaluated.code).toBe(1)
    expect(evaluated.out).toContain("finding:low-contrast did not run: the drawing's checked does not list low-contrast")
    expect(calls(dir)).toEqual([])
  })

  it("refuses a settledBy that names neither a measure on the card nor a finding", async () => {
    const dir = setup({ "cards/button.json": settled("finding:") })
    const result = await run(dir, "eval", button)
    expect(result.code).toBe(2)
    expect(result.err).toContain("settledBy")
  })
})

describe("answers stored by 0.3.0", () => {
  it("reads an old no as a note, says how many and how to judge them again, and deletes nothing", async () => {
    const dir = setup()
    say(dir, { gate: { "main-action": { answer: "no" } } })
    await run(dir, "eval", button)
    const file = path.join(dir, "skiair", "shapes", "button.answers.json")
    const old = readFileSync(file, "utf8").replaceAll(/,\n\s*"note": "[^"]*"/g, "")
    writeFileSync(file, old)
    calls(dir)
    const evaluated = await run(dir, "eval", button)
    expect(evaluated.code).toBe(0)
    expect(calls(dir)).toEqual([])
    expect(evaluated.out).toContain("    gate (globex)  no, a note: answered before 0.4.0, with no fault kind")
    expect(evaluated.out).toContain("2 objections were stored before 0.4.0 with no fault kind, so they are notes; to have them judged again: skiair eval shapes/button --reask-notes")
    expect(readFileSync(file, "utf8")).toBe(old)
    const accepted = await run(dir, "accept", button)
    expect(accepted.code).toBe(0)
    expect(calls(dir)).toEqual([])
    expect(accepted.out).toContain(
      "judged  shapes/button  every rule passed with 2 vendors or more; 2 objections kept as notes, 2 of them stored before 0.4.0 with no fault kind, when a no blocked; to have them judged again: skiair eval shapes/button --reask-notes",
    )

    say(dir,{ gate: { "main-action": { answer: "no", fault: { kind: "outside", at: { layer: "label" } } } } })
    const again = await run(dir, "eval", button, "--reask-notes")
    expect(calls(dir)).toEqual(["gate 2"])
    expect(again.code).toBe(1)
    expect(again.out).toContain("shapes/button: judge round 1 of 3 since its gold")
    expect(stored(dir, "gate", "main-action").map((each) => (each["fault"] as { kind: string }).kind)).toEqual(["outside", "outside"])
  })
})

function edit(dir: string, file: string, from: string, to: string): void {
  const at = path.join(dir, file)
  writeFileSync(at, readFileSync(at, "utf8").replace(from, to))
}
