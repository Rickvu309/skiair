import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { runCli } from "./cli.ts"
import { exampleDir, git, node, project, run } from "./fixture.ts"

type Spec = { readonly id: string; readonly vendor: string; readonly model?: string; readonly loop?: boolean; readonly flaky?: boolean }

const config = (judges: readonly Spec[], extra = ""): string => `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { adapter as example } from "./adapter.ts"

const here = import.meta.dirname
const verdicts = () => (existsSync(path.join(here, "verdicts.json")) ? JSON.parse(readFileSync(path.join(here, "verdicts.json"), "utf8")) : {})
const measured = () => (existsSync(path.join(here, "measures.mjs")) ? import(new URL("measures.mjs", import.meta.url)) : undefined)

const adapter = {
  ...example,
  draw: async (unit, look) => {
    const drawing = await example.draw(unit, look)
    const override = await measured()
    return override === undefined ? drawing : { ...drawing, measures: () => override.measures }
  },
}

const fake = (spec) => ({
  ...spec,
  run: async (batch) => {
    appendFileSync(path.join(here, "calls.jsonl"), JSON.stringify({ judge: spec.id, asks: batch.asks.map((ask) => ask.image + " " + ask.rule) }) + "\\n")
    const wanted = verdicts()[spec.id] ?? {}
    const out = {}
    for (const ask of batch.asks) {
      const answer = wanted[ask.rule] ?? "yes"
      ;(out[ask.image] ??= {})[ask.rule] = { answer, evidence: spec.id + " sees " + ask.rule + " " + answer + " on " + ask.image, ...(answer === "no" ? { fault: { kind: "missing", at: { region: "middle" } } } : {}) }
    }
    const flag = path.join(here, "flaked-" + spec.id)
    if (spec.flaky && batch.asks.length > 1 && !existsSync(flag)) {
      writeFileSync(flag, "")
      const first = batch.asks[0]
      delete out[first.image][first.rule]
    }
    if (existsSync(path.join(here, "mutate"))) {
      const unit = path.join(here, "units", "button.json")
      writeFileSync(unit, readFileSync(unit, "utf8").replace("Save changes", "Save it now"))
    }
    return out
  },
})

export default {
  adapter,
  judges: ${JSON.stringify(judges)}.map(fake),
  ${extra}
}
`

const two: readonly Spec[] = [
  { id: "cheap", vendor: "acme", loop: true },
  { id: "gate", vendor: "globex" },
]

const overflowing = {
  "units/chip.json": JSON.stringify({
    kind: "component",
    label: "Quarterly revenue",
    width: 96,
    height: 28,
    radius: 6,
    looks: { light: { page: "#ffffff", fill: "#f1f5f9", text: "#0f172a" }, dark: { page: "#0b1120", fill: "#1e293b", text: "#e2e8f0" } },
  }),
}

const setup = (judges: readonly Spec[], extra = "heldShare: 0,", files: Readonly<Record<string, string>> = {}): string =>
  project({ "skiair.config.ts": config(judges, extra), ...files }, exampleDir)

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

const say = (dir: string, verdicts: Readonly<Record<string, Readonly<Record<string, string>>>>): void =>
  writeFileSync(path.join(dir, "verdicts.json"), JSON.stringify(verdicts))

const edit = (dir: string, file: string, from: string, to: string): void => {
  const at = path.join(dir, file)
  writeFileSync(at, readFileSync(at, "utf8").replace(from, to))
}

const goldPath = (dir: string, unit: string): string => path.join(dir, "skiair", "shapes", `${unit}.gold.json`)

type GoldFile = { rounds?: number; card?: string; warnings?: string[]; looks: Record<string, { data: string; by: string; overrode?: { reason: string; detail: string }[] }> }
const gold = (dir: string, unit: string): GoldFile => JSON.parse(readFileSync(goldPath(dir, unit), "utf8")) as GoldFile

const button = "shapes/button"

describe("the one re-ask", () => {
  it("re-asks only the answers a batch was refused for, once, and stores the whole batch", async () => {
    const dir = setup([{ id: "flaky", vendor: "acme", flaky: true }], "heldShare: 0, minVendors: 1,")
    const result = await run(dir, "eval", button)
    expect(calls(dir)).toEqual(["flaky 6", "flaky 1"])
    expect(result.out).toContain("asked flaky 6 answers in 1 batch")
    expect(result.out).not.toContain("stored nothing")
    expect((await run(dir, "eval", button)).out).toContain("every answer was already stored; no judge was asked")
    expect(calls(dir)).toEqual([])
  })
})

describe("accept as the gate", () => {
  it("refuses a finding and a measure outside its limit, and asks no judge", async () => {
    const card = JSON.stringify({ job: "x", rules: [{ id: "a", rule: "Is it good?" }], measures: [{ id: "label-room", what: "room", min: 16, unit: "px" }] })
    const dir = setup(two, 'heldShare: 0, findings: "refuse",', { "cards/badge.json": card, ...overflowing })
    const result = await run(dir, "accept", "shapes/chip", "shapes/badge")
    expect(result.code).toBe(1)
    expect(result.out).toContain("refused  shapes/badge  measure  light  label-room = 11 px, below the limit min 16")
    expect(result.out).toContain("refused  shapes/chip   finding  light  overflow  label needs 119px, the box gives 72px")
    expect(result.out).toContain("skiair accept shapes/badge shapes/chip --by <name>")
    expect(calls(dir)).toEqual([])
    expect(existsSync(goldPath(dir, "chip"))).toBe(false)
  })

  it("keeps a finding for gold, refuses a broken measure with no judges configured, and accepts a clean unit word for word", async () => {
    const card = JSON.stringify({ job: "x", rules: [], measures: [{ id: "label-room", what: "room", min: 16, unit: "px" }] })
    const plain = project({ "cards/badge.json": card, ...overflowing }, exampleDir)
    const refused = await run(plain, "accept", "shapes/chip", "shapes/badge")
    expect(refused.code).toBe(1)
    expect(refused.out).toContain("refused  shapes/badge  measure  light  label-room = 11 px, below the limit min 16")
    expect(refused.out).toContain("refused  shapes/chip   measure  light  label-room = -47 px, below the limit min 0")
    expect(refused.out).not.toContain("finding")
    expect(existsSync(goldPath(plain, "chip"))).toBe(false)
    const clean = project({}, exampleDir)
    expect(await run(clean, "accept", "shapes/badge")).toEqual({ code: 0, out: "accepted  shapes/badge  dark\naccepted  shapes/badge  light\n2 looks accepted, 1 gold files written", err: "" })
    expect(gold(clean, "badge").looks["dark"]?.by).toBe("no judge")
  })

  it("refuses a measure that is NaN, text or an empty list, and a card with no rules when judges are configured", async () => {
    const cases: [string, string][] = [
      ['{ "label-room": NaN, corners: [8, 8, 8, 8] }', "label-room is not a number"],
      ['{ "label-room": "20", corners: [8, 8, 8, 8] }', "label-room is not a number"],
      ['{ "label-room": 20, corners: [] }', "corners is an empty list"],
      ['{ "label-room": 20, corners: [8, null, 8, 8] }', "corners[1] is not a number"],
    ]
    for (const [measures, said] of cases) {
      const dir = setup(two, "heldShare: 0,", { "measures.mjs": `export const measures = ${measures}\n` })
      const result = await run(dir, "accept", button)
      expect(result.code, measures).toBe(1)
      expect(result.out, measures).toContain(said)
      expect(calls(dir), measures).toEqual([])
      expect(existsSync(goldPath(dir, "button")), measures).toBe(false)
    }
    const empty = setup(two, "heldShare: 0,", { "cards/badge.json": JSON.stringify({ job: "x", rules: [], measures: [] }) })
    const refused = await run(empty, "accept", "shapes/badge")
    expect(refused.code).toBe(1)
    expect(refused.out).toContain("refused  shapes/badge  card    the card has no rules, so no judge can pass it")
  })

  it("refuses a no from both judges, then one judge's no, naming the rule, the fault and the dissent", async () => {
    const dir = setup(two)
    say(dir, { cheap: { "main-action": "no" }, gate: { "main-action": "no" } })
    const no = await run(dir, "accept", button)
    expect(no.code).toBe(1)
    expect(no.out).toContain('refused  shapes/button  no  light  main-action: cheap (acme) no: missing at region "middle", gate (globex) no: missing at region "middle"; "cheap sees main-action no on image-1"')
    expect(existsSync(goldPath(dir, "button"))).toBe(false)

    const split = setup(two)
    say(split, { gate: { "label-reads": "no" } })
    const result = await run(split, "accept", button)
    expect(result.code).toBe(1)
    expect(result.out).toContain('refused  shapes/button  no  dark   label-reads: cheap (acme) yes, gate (globex) no: missing at region "middle"')
  })

  it("records an override on each look it accepted, writes judges when judges passed, and never the git user name", async () => {
    const dir = setup(two)
    say(dir, { gate: { "label-reads": "no" } })
    expect((await run(dir, "accept", button, "--by", "")).code).toBe(2)
    expect((await run(dir, "accept", button, "--by", "judges")).code).toBe(2)
    const result = await run(dir, "accept", button, "--by", "Ana")
    expect(result.code).toBe(0)
    expect(result.out).toContain('overridden  shapes/button  no  light  label-reads: cheap (acme) yes, gate (globex) no: missing at region "middle"')
    expect(result.out).toContain("overridden by Ana, recorded in skiair/shapes/button.gold.json")
    const drawn = JSON.parse((await run(dir, "draw", button, "--json")).out) as { look: string; digest: string }[]
    const looks = gold(dir, "button").looks
    for (const { look, digest } of drawn) {
      expect(looks[look]?.data).toBe(digest)
      expect(looks[look]?.by).toBe("Ana")
      expect(looks[look]?.overrode?.map((each) => each.reason)).toEqual(["no"])
    }
    expect(readdirSync(path.join(dir, "skiair", "shapes")).sort()).toEqual(["button.answers.json", "button.gold.json"])

    say(dir, {})
    edit(dir, "units/button.json", '"#3b82f6"', '"#60a5fa"')
    edit(dir, "units/button.json", '"#2563eb"', '"#1d4ed8"')
    const clean = await run(dir, "accept", button)
    expect(clean.code, clean.out).toBe(0)
    expect(clean.out).toContain("judged  shapes/button  every rule passed with 2 vendors or more")
    expect(gold(dir, "button").looks["dark"]).toMatchObject({ by: "judges" })
    expect(gold(dir, "button").looks["dark"]?.overrode).toBeUndefined()
  })

  it("writes the digests the judges judged, never a redraw made while they judged", async () => {
    const dir = setup(two)
    writeFileSync(path.join(dir, "mutate"), "")
    const result = await run(dir, "accept", button)
    expect(result.code).toBe(0)
    rmSync(path.join(dir, "mutate"))
    const moved = await run(dir, "check", button)
    expect(moved.code).toBe(1)
    expect(moved.out).toContain("changed  shapes/button  light")
    edit(dir, "units/button.json", "Save it now", "Save changes")
    expect((await run(dir, "check", button)).out).toBe("2 drawings in 1 units: all same as gold")
  })

  it("keeps a unit with no card as before, and says no judgment was made", async () => {
    const dir = setup(two)
    const badge = await run(dir, "accept", "shapes/badge")
    expect(badge.code).toBe(0)
    expect(badge.out).toContain("shapes/badge  no card, so no judgment was made")
    expect(calls(dir)).toEqual([])
  })

  it("drops the gold of a removed unit by its id with judges configured", async () => {
    const dir = setup(two)
    await run(dir, "accept", "shapes/badge")
    rmSync(path.join(dir, "units", "badge.json"))
    const checked = await run(dir, "check")
    expect(checked.out).toContain("gone  shapes/badge   dark")
    const dropped = await run(dir, "accept", "shapes/badge")
    expect(dropped.code, dropped.err).toBe(0)
    expect(dropped.out).toContain("dropped  shapes/badge  dark")
    expect(existsSync(goldPath(dir, "badge"))).toBe(false)
  })

  it("warns on every accept, and records it, when one judge is both loop and accept judge or minVendors is 1", async () => {
    const unflagged = setup([
      { id: "a", vendor: "acme" },
      { id: "b", vendor: "globex" },
    ])
    const first = await run(unflagged, "accept", button)
    expect(first.code).toBe(0)
    expect(first.err).toBe("warning: no judge is marked loop: true, so the judges eval asks in the loop are the judges accept asks; the gold records it")
    expect(gold(unflagged, "button").warnings).toEqual(["no judge is marked loop: true, so the judges eval asks in the loop are the judges accept asks; the gold records it"])
    const single = setup([{ id: "only", vendor: "acme" }], "heldShare: 0, minVendors: 1,")
    const alone = await run(single, "accept", button)
    expect(alone.err.split("\n")).toHaveLength(1)
    expect(alone.err).toContain("minVendors is 1, so one vendor's yes passes a rule")
  })
})

describe("the answer store", () => {
  it("refuses an answer file written by hand or holding a merge conflict, in one line, exit 2", async () => {
    const dir = setup(two)
    await run(dir, "eval", button)
    const file = path.join(dir, "skiair", "shapes", "button.answers.json")
    const good = readFileSync(file, "utf8")
    const digest = /"(sha256:[0-9a-f]{64})"/.exec(good)?.[1] ?? ""
    const forged = JSON.stringify({ skiair: "answers 1", unit: button, round: 1, answers: { cheap: { [digest]: { [digest]: {} } } } })
    for (const [text, said] of [
      [forged, "skiair/shapes/button.answers.json is not a skiair answer file: cheap's answer"],
      ["<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> b\n", "skiair/shapes/button.answers.json holds a merge conflict; answers are keyed by judge, picture and rule, so keeping both sides loses nothing"],
    ] as const) {
      writeFileSync(file, text)
      for (const command of ["eval", "accept"]) {
        const result = await run(dir, command, button)
        expect(result.code, command).toBe(2)
        expect(result.err.split("\n"), command).toHaveLength(1)
        expect(result.err, command).toContain(said)
        const json = await run(dir, command, button, "--json")
        expect(JSON.parse(json.out), command).toEqual({ error: result.err })
      }
    }
    expect(existsSync(goldPath(dir, "button"))).toBe(false)
  })

  it("keeps two rules with one question apart, and asks again when the card's job changes", async () => {
    const card = { job: "The one action on a form.", rules: [{ id: "one", rule: "Is the label readable?" }, { id: "two", rule: "Is the label readable?" }], measures: [] }
    const dir = setup(two, "heldShare: 0,", { "cards/badge.json": JSON.stringify(card) })
    say(dir, { cheap: { one: "no" }, gate: { one: "no" } })
    const refused = await run(dir, "accept", "shapes/badge")
    expect(refused.out).toContain('refused  shapes/badge  no  light  one: cheap (acme) no: missing at region "middle", gate (globex) no: missing at region "middle"')
    expect(refused.out).not.toContain("  two:")
    say(dir, {})
    calls(dir)
    edit(dir, "cards/badge.json", "The one action on a form.", "A status label beside a title.")
    const asked = await run(dir, "accept", "shapes/badge")
    expect(calls(dir)).toEqual(["cheap 4", "gate 4"])
    expect(asked.code).toBe(0)
  })
})

describe("the limits", () => {
  it("allows three judge rounds per gold, eval and accept alike, then asks a person", async () => {
    const dir = setup(two)
    say(dir, { gate: { "main-action": "no" } })
    await run(dir, "eval", button)
    expect(calls(dir)).toEqual(["cheap 6"])
    edit(dir, "units/button.json", '"#3b82f6"', '"#60a5fa"')
    const second = await run(dir, "eval", button)
    expect(second.out).toContain("shapes/button: judge round 2 of 3 since its gold")
    expect(calls(dir)).toEqual(["cheap 3"])
    const third = await run(dir, "accept", button)
    expect(third.code).toBe(1)
    expect(calls(dir)).toEqual(["gate 6"])
    edit(dir, "units/button.json", '"#60a5fa"', '"#93c5fd"')
    for (const command of ["eval", "accept"]) {
      const spent = await run(dir, command, button)
      expect(spent.code, command).toBe(1)
      expect(spent.out, command).toContain("3 judge rounds used since its gold")
      expect(spent.out, command).toContain(`skiair accept shapes/button --by <name>`)
      expect(calls(dir), command).toEqual([])
    }
    const same = await run(dir, "eval", button, "--look", "light")
    expect(same.out).not.toContain("judge rounds used")

    expect((await run(dir, "accept", button, "--by", "Ana")).code).toBe(0)
    expect(gold(dir, "button").rounds).toBe(3)
    edit(dir, "units/button.json", '"#93c5fd"', '"#1d4ed8"')
    expect((await run(dir, "eval", button)).out).toContain("shapes/button: judge round 1 of 3 since its gold")
  })

  it("counts every accept that asks a judge, so repeating accept runs out", async () => {
    const dir = setup(two)
    say(dir, { gate: { "main-action": "no" } })
    const colors = ["#111111", "#222222", "#333333", "#444444"]
    const codes: string[] = []
    let from = "#3b82f6"
    for (const color of colors) {
      edit(dir, "units/button.json", `"${from}"`, `"${color}"`)
      from = color
      const result = await run(dir, "accept", button)
      codes.push(`${String(result.code)} ${calls(dir).join(",")}`)
    }
    expect(codes).toEqual(["1 cheap 6,gate 6", "1 cheap 3,gate 3", "1 cheap 3,gate 3", "1 "])
  })

  it("keeps the answer store to the pictures in gold and drawn now when only accept --look is used", async () => {
    const dir = setup(two)
    expect((await run(dir, "accept", button)).code).toBe(0)
    let from = "#3b82f6"
    for (const color of ["#111111", "#222222", "#333333"]) {
      edit(dir, "units/button.json", `"${from}"`, `"${color}"`)
      from = color
      expect((await run(dir, "accept", button, "--look", "dark")).code).toBe(0)
    }
    const book = JSON.parse(readFileSync(path.join(dir, "skiair", "shapes", "button.answers.json"), "utf8")) as { answers: Record<string, Record<string, unknown>> }
    const pictures = new Set(Object.values(gold(dir, "button").looks).map((look) => look.data))
    for (const [judge, looks] of Object.entries(book.answers)) expect(new Set(Object.keys(looks)), judge).toEqual(pictures)
  })

  it("keeps the count when the answer file is deleted after a gold, or the gold is reformatted", async () => {
    const dir = setup(two)
    await run(dir, "accept", button)
    const answers = path.join(dir, "skiair", "shapes", "button.answers.json")
    edit(dir, "units/button.json", '"#3b82f6"', '"#60a5fa"')
    await run(dir, "eval", button)
    await run(dir, "eval", button, "--look", "dark")
    writeFileSync(goldPath(dir, "button"), `${JSON.stringify(gold(dir, "button"))}  \n`)
    edit(dir, "units/button.json", '"#60a5fa"', '"#93c5fd"')
    expect((await run(dir, "eval", button)).out).toContain("judge round 2 of 3")
    rmSync(answers)
    const deleted = await run(dir, "eval", button)
    expect(deleted.code).toBe(2)
    expect(deleted.err).toContain("skiair/shapes/button.answers.json counts 0 judge rounds, but skiair/shapes/button.gold.json was accepted after round 1")
    expect(deleted.err).toContain("git checkout -- skiair/shapes/button.answers.json")
    expect(calls(dir).at(-1)).toBe("cheap 3")
  })

  it("reports a gold whose card changed: remove a rule, accept, restore it", async () => {
    const dir = setup(two)
    const rule = '    { "id": "main-action", "rule": "Does the button read as the main action, stronger than anything beside it?" },\n'
    edit(dir, "cards/button.json", rule, "")
    expect((await run(dir, "accept", button)).code).toBe(0)
    expect((await run(dir, "check", button)).code).toBe(0)
    edit(dir, "cards/button.json", '"rules": [\n', `"rules": [\n${rule}`)
    const restored = await run(dir, "check", button)
    expect(restored.code).toBe(1)
    expect(restored.out).toContain("card  shapes/button  its card changed since the gold")
    expect(restored.out).toContain("2 drawings in 1 units: 2 same, 1 card changed")
    expect(restored.out).toContain("make it gold: skiair accept shapes/button")
    calls(dir)
    const narrowed = await run(dir, "accept", button, "--look", "dark")
    expect(narrowed.code).toBe(1)
    expect(narrowed.out).toContain("the card changed since the gold, so every look is judged again")
    expect((await run(dir, "accept", button)).code).toBe(0)
    expect(calls(dir)).toEqual(["cheap 2", "gate 2"])
    expect((await run(dir, "check", button)).code).toBe(0)
  })

  it("never shows the loop a held rule's answer or a count of held rules, asks every judge it at accept, and names it there with only the accept judges' answers", async () => {
    const dir = setup(two, "")
    say(dir, { gate: { "dark-edge": "no" } })
    const loop = await run(dir, "eval", button)
    expect(calls(dir)).toEqual(["cheap 4"])
    expect(loop.out).not.toContain("dark-edge")
    expect(loop.code).toBe(0)

    const refused = await run(dir, "accept", button)
    expect(refused.code).toBe(1)
    expect(calls(dir).sort()).toEqual(["cheap 2", "gate 6"])
    expect(refused.out).toContain("refused  shapes/button  held  light  dark-edge: gate (globex) no")
    const json = await run(dir, "accept", button, "--json")
    const held = (JSON.parse(json.out) as { refused: { detail: string }[] }).refused.filter((reason) => reason.detail.startsWith("dark-edge"))
    expect(held.length).toBeGreaterThan(0)
    for (const text of [refused.out, ...held.map((reason) => reason.detail)]) expect(text).not.toMatch(/dark-edge:[^\n]*cheap/)

    for (const args of [[button], [button, "--json"]]) {
      const again = await run(dir, "eval", ...args)
      expect(again.code).toBe(0)
      expect(again.out).not.toContain("dark-edge")
      expect(again.out).not.toMatch(/held rules? (failed|passed)|"held"/)
    }
    edit(dir, "cards/button.json", '"id": "dark-edge"', '"id": "edge-on-dark"')
    await run(dir, "accept", button)
    expect(calls(dir).sort()).toEqual(["cheap 2", "gate 2"])
  })

  it("passes a good unit of the shipped example with one loop judge, one accept judge and the default settings", async () => {
    const dir = setup(two, "")
    const loop = await run(dir, "eval", button)
    expect(loop.code, loop.out).toBe(0)
    expect(calls(dir)).toEqual(["cheap 4"])
    const accepted = await run(dir, "accept", button)
    expect(accepted.code, accepted.out).toBe(0)
    expect(accepted.out).toContain("judged  shapes/button  every rule passed with 2 vendors or more")
    expect(calls(dir).sort()).toEqual(["cheap 2", "gate 6"])
    expect((await run(dir, "check", button)).code).toBe(0)
  })

  it("ends eval with how many held questions accept will still ask, and never a plain pass", async () => {
    const some = setup(two, "")
    const first = await run(some, "eval", button)
    expect(first.out.split("\n").at(-1)).toBe("not a pass yet: 4 answers came from one vendor only; accept needs 2 vendors and asks gate too; accept will still ask 2 held questions")
    const again = await run(some, "eval", button)
    expect(again.out.split("\n").at(-1)).toBe("not a pass yet: 4 answers came from one vendor only; accept needs 2 vendors and asks gate too; accept will still ask 2 held questions")
    const all = setup(two, "heldShare: 0.9,")
    const held = await run(all, "eval", button)
    expect(held.code, held.out).toBe(0)
    expect(calls(all)).toEqual([])
    expect(held.out).not.toContain("every answer was already stored")
    expect(held.out.split("\n").at(-1)).toBe("not a pass yet: accept will still ask 6 held questions")
    const json = JSON.parse((await run(all, "eval", button, "--json")).out) as { heldForAccept: number }
    expect(json.heldForAccept).toBe(6)
  })

  it("asks a judge again when its vendor or model changes behind the same id", async () => {
    const dir = setup(two)
    const judgeAs = (vendor: string, model?: string): void =>
      writeFileSync(path.join(dir, "skiair.config.ts"), config([{ id: "cheap", vendor, loop: true, ...(model === undefined ? {} : { model }) }, { id: "gate", vendor: "globex" }], "heldShare: 0,"))
    node(dir, "eval", button)
    expect(calls(dir)).toEqual(["cheap 6"])
    node(dir, "eval", button)
    expect(calls(dir)).toEqual([])
    judgeAs("initech")
    node(dir, "eval", button)
    expect(calls(dir)).toEqual(["cheap 6"])
    judgeAs("initech", "m1")
    node(dir, "eval", button)
    expect(calls(dir)).toEqual(["cheap 6"])
    judgeAs("initech", "m1")
    node(dir, "eval", button)
    expect(calls(dir)).toEqual([])
    judgeAs("initech", "m2")
    const changed = node(dir, "eval", button)
    expect(calls(dir)).toEqual([])
    expect(changed.out).toContain("3 judge rounds used since its gold")
    const stored = JSON.parse(readFileSync(path.join(dir, "skiair", "shapes", "button.answers.json"), "utf8")) as { answers: Record<string, Record<string, Record<string, { vendor?: string; model?: string }>>> }
    for (const rules of Object.values(stored.answers["cheap"] ?? {})) for (const answer of Object.values(rules)) expect([answer.vendor, answer.model]).toEqual(["initech", "m1"])
  })

  it("refuses at once, before any judge or round, a config whose judges can never pass a rule", async () => {
    for (const [judges, extra, words] of [
      [two, "minVendors: 3,", "minVendors is 3, but the judges come from 2 vendors (acme, globex)"],
      [[{ id: "a", vendor: "acme" }, { id: "b", vendor: "acme" }], "", "minVendors is 2, but the judges come from 1 vendor (acme)"],
      [[{ id: "a", vendor: "acme", loop: true }, { id: "b", vendor: "globex", loop: true }], "", "every judge is marked loop: true"],
    ] as const) {
      const dir = setup(judges, extra)
      for (const command of ["eval", "accept"]) {
        const result = await run(dir, command, button)
        expect(result.code, `${command}: ${result.out}`).toBe(2)
        expect(result.err).toContain(words)
        expect(result.err.split("\n")).toHaveLength(1)
      }
      expect(calls(dir)).toEqual([])
      expect(existsSync(path.join(dir, "skiair", "shapes", "button.answers.json"))).toBe(false)
    }
  })

  it("lets a person answer a seeded sample, keeps it in the answer file, and refuses piped input", async () => {
    const dir = setup([
      { id: "cheap", vendor: "acme" },
      { id: "gate", vendor: "globex" },
    ])
    say(dir, { gate: { "main-action": "no" } })
    await run(dir, "eval", button)
    git(dir, "add", "-A")
    const piped = await run(dir, "eval", "--sample", "1", "--by", "Ana")
    expect(piped.code).toBe(2)
    expect(piped.err).toBe("eval --sample asks a person at a terminal, and stdin is not one; give the command to a person to run in their terminal")
    const prompts: string[] = []
    const out: string[] = []
    const read = async (prompt: string): Promise<string> => {
      prompts.push(prompt)
      return prompt.includes("main action") ? "no" : prompts.length === 1 ? "maybe" : "yes"
    }
    const code = await runCli(["eval", "--sample", "4", "--by", "Ana Le", "--seed", "7"], { out: (line) => out.push(line), err: () => undefined }, {
      cwd: dir,
      now: () => new Date("2026-12-07T09:00:00Z"),
      read,
    })
    expect(code).toBe(0)
    const shown = prompts.filter((prompt, index) => prompts.indexOf(prompt) === index)
    expect(shown).toHaveLength(4)
    expect(shown[0]).toMatch(/^1 of 4 {2}shapes\/button {2}.*\.skiair[\\/]sample[\\/]1\.png\n {2}job: /)
    for (const prompt of prompts) expect(prompt).not.toMatch(/cheap|gate|sees/)
    expect(out[0]).toBe("Ana Le answered 4 of 4 (seed 7):")
    const main = shown.filter((prompt) => prompt.includes("main action")).length
    expect(out.slice(1)).toEqual([`cheap  (acme)    agreed ${String(4 - main)} of 4  ${String(Math.round(25 * (4 - main)))}%`, "gate   (globex)  agreed 4 of 4  100%"])
    expect(readdirSync(path.join(dir, "skiair", "shapes"))).toEqual(["button.answers.json"])
    expect(readFileSync(path.join(dir, "skiair", "shapes", "button.answers.json"), "utf8")).toContain('"person.ana-le"')

    const again: string[] = []
    await runCli(["eval", "--sample", "4", "--by", "Ana Le", "--seed", "7"], { out: () => undefined, err: () => undefined }, {
      cwd: dir,
      read: async (prompt) => (again.push(prompt), "skip"),
    })
    expect(again).toEqual(shown)
  })
})
