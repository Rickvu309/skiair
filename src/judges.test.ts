import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { answerProblems, planBatches, type Picture } from "./batch.ts"
import { exampleDir, project, run } from "./fixture.ts"
import type { Unit } from "./types.ts"

const judgesConfig = (names: readonly string[], extra = ""): string => `import { appendFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { adapter } from "./adapter.ts"

const log = (judge, batch) =>
  appendFileSync(path.join(import.meta.dirname, "calls.jsonl"), JSON.stringify({ judge, asks: batch.asks.map((ask) => ask.image + " " + ask.rule) }) + "\\n")

const answer = (batch, pick) => {
  const out = {}
  for (const ask of batch.asks) (out[ask.image] ??= {})[ask.rule] = pick(ask)
  return out
}

const fakes = {
  yes: { vendor: "acme", run: async (batch) => (log("yes", batch), answer(batch, (ask) => ({ answer: "yes", evidence: "the " + ask.rule + " on " + ask.image + " looks right" }))) },
  other: {
    vendor: "globex",
    run: async (batch) =>
      (log("other", batch),
      answer(batch, (ask) => ({
        answer: ask.rule === "main-action" ? "no" : "yes",
        ...(ask.rule === "main-action" ? { fault: { kind: "missing", at: { region: "middle" } } } : {}),
        evidence: ask.rule === "main-action" ? "a pale fill on " + ask.image + " reads as secondary" : "on " + ask.image + " the " + ask.rule + " holds up",
      }))),
  },
  partial: {
    vendor: "initech",
    run: async (batch) => {
      log("partial", batch)
      const out = answer(batch, (ask) => ({ answer: "yes", evidence: "plainly fine for " + ask.rule + " on " + ask.image }))
      const last = batch.asks.at(-1)
      delete out[last.image][last.rule]
      return out
    },
  },
  echo: { vendor: "umbrella", run: async (batch) => (log("echo", batch), answer(batch, () => ({ answer: "yes", evidence: "the label reads clearly against the fill" }))) },
  vandal: {
    vendor: "hooli",
    run: async (batch) => {
      log("vandal", batch)
      writeFileSync(path.join(batch.dir, "images", batch.asks[0].image + ".png"), "x")
      return answer(batch, (ask) => ({ answer: "yes", evidence: "the " + ask.rule + " on " + ask.image + " looks right" }))
    },
  },
  thrower: { vendor: "acme", run: async (batch) => { log("thrower", batch); throw new Error("rate limited") } },
  peek: {
    vendor: "acme",
    run: async (batch) => {
      writeFileSync(path.join(import.meta.dirname, "peek.json"), JSON.stringify({ dir: batch.dir, brief: batch.brief }))
      return fakes.yes.run(batch)
    },
  },
}

export default {
  adapter,
  judges: ${JSON.stringify(names)}.map((name) => { const [id, loop] = name.split(":"); return { id, ...fakes[id], ...(loop === undefined ? {} : { loop: true }) } }),
  heldShare: 0,
  ${extra}
}
`

const setup = (names: readonly string[], files: Readonly<Record<string, string>> = {}, extra = ""): string => {
  const dir = project({ "skiair.config.ts": judgesConfig(names, extra), ...files }, exampleDir)
  return dir
}

const calls = (dir: string): { judge: string; asks: string[] }[] => {
  const file = path.join(dir, "calls.jsonl")
  if (!existsSync(file)) return []
  const text = readFileSync(file, "utf8")
  writeFileSync(file, "")
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { judge: string; asks: string[] })
}

const edit = (dir: string, file: string, from: string, to: string): void => {
  const at = path.join(dir, file)
  writeFileSync(at, readFileSync(at, "utf8").replace(from, to))
}

const answers = (dir: string): string => readFileSync(path.join(dir, "skiair", "shapes", "button.answers.json"), "utf8")
const sideFiles = (dir: string): string[] => readdirSync(path.join(dir, "skiair", "shapes")).sort()

describe("eval with judges", () => {
  it("asks no judge when a unit fails a cheap stage", async () => {
    const card = JSON.stringify({ job: "x", rules: [{ id: "a", rule: "Is it good?" }], measures: [{ id: "label-room", what: "room", min: 16, unit: "px" }] })
    const dir = setup(["yes", "other"], { "cards/badge.json": card })
    const result = await run(dir, "eval", "shapes/badge")
    expect(result.code).toBe(1)
    expect(result.out).toContain("shapes/badge  light  measures  label-room = 11 px, below the limit min 16")
    expect(calls(dir)).toEqual([])
  })

  it("asks only what is missing, stores it, and prints every no with both judges' evidence", async () => {
    const dir = setup(["yes", "other"])
    const first = await run(dir, "eval", "shapes/button")
    expect(first.code).toBe(1)
    const asked = calls(dir)
    expect(asked.map((call) => [call.judge, call.asks.length]).sort()).toEqual([
      ["other", 6],
      ["yes", 6],
    ])
    expect(first.out).toContain("shapes/button  light  3 rules: 2 pass, 1 no")
    expect(first.out).toContain(
      ["  no  main-action", "    yes (acme)  yes  the main-action on image-2 looks right", '    other (globex)  no: missing at region "middle"  a pale fill on image-2 reads as secondary'].join(
        "\n",
      ),
    )
    expect(first.out).toContain("asked yes 6 answers in 1 batch, other 6 answers in 1 batch")
    expect(first.out).toContain("shapes/button: judge round 1 of 3 since its gold, eval and accept alike")
    expect(sideFiles(dir)).toEqual(["button.answers.json"])
    const stored = answers(dir)

    const second = await run(dir, "eval", "shapes/button")
    expect(calls(dir)).toEqual([])
    expect(second.out).toContain("every answer was already stored; no judge was asked")
    expect(second.out).not.toContain("judge round")
    expect(answers(dir)).toBe(stored)

    edit(dir, "cards/button.json", "Can the label be read at a glance", "Can the label be read at once")
    await run(dir, "eval", "shapes/button")
    const reasked = calls(dir)
    expect(reasked.map((call) => call.judge).sort()).toEqual(["other", "yes"])
    for (const call of reasked) expect(call.asks.map((ask) => ask.split(" ")[1])).toEqual(["label-reads", "label-reads"])

    edit(dir, "units/button.json", '"#3b82f6"', '"#60a5fa"')
    const third = await run(dir, "eval", "shapes/button")
    expect(third.out).toContain("shapes/button: judge round 3 of 3 since its gold")
    const relooked = calls(dir)
    expect(relooked).toHaveLength(2)
    for (const call of relooked) expect(call.asks).toEqual(["image-1 label-reads", "image-1 main-action", "image-1 dark-edge"])

    edit(dir, "cards/button.json", '{ "id": "main-action", "rule": "Does the button read as the main action, stronger than anything beside it?" },', "")
    const removed = await run(dir, "eval", "shapes/button")
    expect(calls(dir)).toEqual([])
    expect(removed.code).toBe(0)
  })

  it("marks agreement from one vendor as provisional", async () => {
    const dir = setup(["yes:loop", "other"])
    const result = await run(dir, "eval", "shapes/button")
    expect(result.code).toBe(0)
    expect(result.out).toContain("shapes/button  dark  3 rules: 3 provisional")
    expect(result.out).toContain("  provisional, one vendor (acme): label-reads, main-action, dark-edge")
  })

  it("stores nothing from a partial result, says so in one line per judge, and counts the round", async () => {
    const dir = setup(["yes", "partial"])
    const result = await run(dir, "eval", "shapes/button")
    expect(result.code).toBe(1)
    expect(result.out).toContain(
      "partial: 1 of 1 batch stored nothing after one re-ask (1 problem; first: image-2 dark-edge: no answer); this judge round still counts; --json lists every problem; run it again: skiair eval shapes/button",
    )
    expect(result.out).toContain("shapes/button  light  3 rules: 3 unanswered")
    expect(result.out).not.toContain("  unanswered  label-reads")
    const again = JSON.parse((await run(dir, "eval", "shapes/button", "--json")).out) as { pairs: { state: string }[]; judges: { judge: string; failed: { problems: string[] }[] }[] }
    expect(again.pairs.filter((pair) => pair.state === "unanswered")).toHaveLength(6)
    expect(again.judges.find((report) => report.judge === "partial")?.failed[0]?.problems).toEqual(["refused again after one re-ask of 1 answer:", "image-2 dark-edge: no answer"])
    expect(calls(dir).map((call) => [call.judge, call.asks.length])).toEqual([
      ["yes", 6],
      ["partial", 6],
      ["partial", 1],
      ["partial", 6],
      ["partial", 1],
    ])
  })

  it("refuses evidence repeated across images, changed images and a judge that throws", async () => {
    const echo = await run(setup(["echo"], {}, "minVendors: 1,"), "eval", "shapes/button", "--json")
    expect(echo.out).toContain("image-2 label-reads: evidence repeats image-1 word for word")
    const vandal = await run(setup(["vandal"], {}, "minVendors: 1,"), "eval", "shapes/button")
    expect(vandal.out).toContain("first: image-1.png changed while the judge ran")
    const thrower = setup(["thrower"], {}, "minVendors: 1,")
    const threw = await run(thrower, "eval", "shapes/button")
    expect(threw.out).toContain("thrower: 1 of 1 batch stored nothing (1 problem; first: the judge threw: rate limited); this judge round still counts")
    expect(threw.out).toContain("shapes/button: judge round 1 of 3 since its gold")
  })

  it("hands the judge a folder whose names reveal nothing, with the answer count on top", async () => {
    const dir = setup(["peek"], {}, "minVendors: 1,")
    await run(dir, "eval", "shapes/button")
    const { dir: folder, brief } = JSON.parse(readFileSync(path.join(dir, "peek.json"), "utf8")) as { dir: string; brief: string }
    expect(brief.split("\n")[0]).toBe("# 6 answers expected")
    expect(brief).not.toContain("shapes/")
    expect(brief).toContain("| dark-edge | Does the button's edge stay visible against the page around it? | the page around the button is dark | image-1, image-2 |")
    expect(folder).not.toContain("button")
    expect(existsSync(folder)).toBe(false)
  })

  it("refuses a judge config it cannot use", async () => {
    const dir = project({ "skiair.config.ts": 'import { adapter } from "./adapter.ts"\nexport default { adapter, judges: [{ id: "a b", vendor: "x", run: async () => ({}) }] }\n' }, exampleDir)
    const result = await run(dir, "eval", "shapes/button")
    expect(result.code).toBe(2)
    expect(result.err).toContain('each judge needs an id of letters, digits, dots, dashes or underscores that does not start with "person."; got "a b"')
  })
})

describe("batches and answer checks", () => {
  const picture = (unit: string, index: number): Picture => ({
    unit: { id: unit } as Unit,
    card: { job: "x", rules: [], measures: [] },
    digest: `sha256:${unit}${String(index)}`,
    image: new Uint8Array(),
    rules: [],
  })
  const units = (id: string, count: number): Picture[] => {
    const unit = { id } as Unit
    return Array.from({ length: count }, (_, index) => ({ ...picture(id, index), unit }))
  }

  it("keeps one unit's looks together and splits only a unit larger than a batch", () => {
    const batches = planBatches([...units("a", 4), ...units("b", 4), ...units("c", 12), ...units("d", 2)], 10)
    expect(batches.map((batch) => batch.pictures.map((each) => each.unit.id).join(""))).toEqual(["aaaabbbb", "cccccccccc", "cc", "dd"])
  })

  it("checks values, n/a only on a rule with when, and evidence of five words", () => {
    const asks = [
      { image: "image-1", rule: "a", question: "a?" },
      { image: "image-1", rule: "b", question: "b?", when: "it has a legend" },
      { image: "image-1", rule: "c", question: "c?" },
    ]
    expect(
      answerProblems(asks, {
        "image-1": { a: { answer: "n/a", evidence: "there is no legend at all here" }, b: { answer: "n/a", evidence: "no legend is drawn on it" }, c: { answer: "maybe", evidence: "too short" } },
      }),
    ).toEqual(["image-1 a: n/a is allowed only on a rule with when", 'image-1 c: answer must be yes, no or n/a, not "maybe"', "image-1 c: evidence needs at least five words"])
  })
})
