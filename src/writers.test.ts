import { execFile } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { exampleDir, project, run } from "./fixture.ts"

const config = `import { appendFileSync, existsSync } from "node:fs"
import { adapter } from "./adapter.ts"

const judge = (id, vendor, loop, no) => ({
  id,
  vendor,
  loop,
  run: async (batch) => {
    appendFileSync(new URL("calls.log", import.meta.url), id + "\\n")
    if (id === "gate" && process.env.GATE_WAITS_FOR !== undefined) while (!existsSync(process.env.GATE_WAITS_FOR)) await new Promise((done) => setTimeout(done, 10))
    if (process.env.JUDGE_WAIT !== undefined) await new Promise((done) => setTimeout(done, Math.random() * Number(process.env.JUDGE_WAIT)))
    const out = {}
    for (const ask of batch.asks) (out[ask.image] ??= {})[ask.rule] = { answer: ask.rule === no ? "no" : "yes", evidence: id + " sees " + ask.rule + " on " + ask.image + " clearly", ...(ask.rule === no ? { fault: { kind: "missing", at: { region: "middle" } } } : {}) }
    return out
  },
})

export default { adapter, heldShare: 0, judges: [judge("cheap", "acme", true, process.env.NO_RULE), judge("gate", "globex", false, process.env.NO_RULE)] }
`

const entry = pathToFileURL(path.join(import.meta.dirname, "index.ts")).href
const script = `import { runCli } from ${JSON.stringify(entry)}
process.exitCode = await runCli(process.argv.slice(1), { out: () => {}, err: (line) => console.error(line) })`

const child = (dir: string, env: Record<string, string>, ...args: string[]) =>
  promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, ...args, "--jobs", "1"], { cwd: dir, env: { ...process.env, ...env } }).catch(
    (error: { code?: number; stderr?: string }) => ({ code: error.code, stderr: error.stderr }),
  )

const label = (dir: string, round: number): void => {
  const file = path.join(dir, "units", "button.json")
  writeFileSync(file, readFileSync(file, "utf8").replace(/"label": "[^"]*"/, `"label": "Save v${String(round)}"`))
}

type Gold = { rounds?: number; looks: Record<string, { by: string; data: string; overrode?: { reason: string }[] }> }
const gold = (dir: string): Gold => JSON.parse(readFileSync(path.join(dir, "skiair", "shapes", "button.gold.json"), "utf8")) as Gold
const calls = (dir: string): string[] => {
  const file = path.join(dir, "calls.log")
  const text = existsSync(file) ? readFileSync(file, "utf8") : ""
  writeFileSync(file, "")
  return text.split("\n").filter((line) => line !== "")
}

describe("two writers on one unit", () => {
  it("lose no look and no override record when two accepts override at once", async () => {
    const dir = project({ "skiair.config.mjs": config }, exampleDir)
    const no = { NO_RULE: "main-action" }
    const rounds = 3
    for (let round = 1; round <= rounds; round++) {
      label(dir, round)
      await Promise.all([child(dir, no, "accept", "shapes/button", "--look", "light", "--by", "agentA"), child(dir, no, "accept", "shapes/button", "--look", "dark", "--by", "agentB")])
      expect((await run(dir, "check", "shapes/button")).out, `round ${String(round)}`).toBe("2 drawings in 1 units: all same as gold")
      const looks = gold(dir).looks
      expect([looks["light"]?.by, looks["dark"]?.by], `round ${String(round)}`).toEqual(["agentA", "agentB"])
      expect([looks["light"]?.overrode?.[0]?.reason, looks["dark"]?.overrode?.[0]?.reason], `round ${String(round)}`).toEqual(["no", "no"])
    }
  }, 60_000)

  it("keep every stored answer of both looks when two accepts of one unit judge and prune at once", async () => {
    const dir = project({ "skiair.config.mjs": config }, exampleDir)
    const env = { NO_RULE: "main-action", JUDGE_WAIT: "40" }
    const answers = path.join(dir, "skiair", "shapes", "button.answers.json")
    const rounds = Number(process.env["SKIAIR_WRITERS_ROUNDS"] ?? "4")
    for (let round = 1; round <= rounds; round++) {
      label(dir, round)
      await Promise.all([child(dir, env, "accept", "shapes/button", "--look", "light", "--by", "agentA"), child(dir, env, "accept", "shapes/button", "--look", "dark", "--by", "agentB")])
      const looks = gold(dir).looks
      expect([looks["light"]?.overrode?.map((each) => each.reason), looks["dark"]?.overrode?.map((each) => each.reason)], `round ${String(round)}`).toEqual([["no"], ["no"]])
      const book = (JSON.parse(readFileSync(answers, "utf8")) as { answers: Record<string, Record<string, Record<string, unknown>>> }).answers
      const rules = Math.max(...Object.values(book).flatMap((byLook) => Object.values(byLook).map((byRule) => Object.keys(byRule).length)))
      for (const judge of ["cheap", "gate"]) {
        for (const look of ["light", "dark"]) {
          expect(Object.keys(book[judge]?.[looks[look]?.data ?? ""] ?? {}), `round ${String(round)}: ${judge}'s answers on ${look}`).toHaveLength(rules)
        }
      }
    }
  }, 120_000)

  it("never prune the answers another accept is judging, nor the ones it accepts", async () => {
    const dir = project({ "skiair.config.mjs": config }, exampleDir)
    const no = { NO_RULE: "main-action" }
    const answers = path.join(dir, "skiair", "shapes", "button.answers.json")
    const book = () => (JSON.parse(readFileSync(answers, "utf8")) as { answers: Record<string, Record<string, Record<string, unknown>>> }).answers
    for (let round = 1; round <= 2; round++) {
      label(dir, round)
      await child(dir, no, "accept", "shapes/button", "--look", "light", "--by", "agentA")
      const before = Object.keys(book()["cheap"] ?? {}).length
      const release = path.join(dir, `release-${String(round)}`)
      const judging = child(dir, { ...no, GATE_WAITS_FOR: release }, "accept", "shapes/button", "--look", "dark", "--by", "agentB")
      while (Object.keys(book()["cheap"] ?? {}).length === before) await new Promise((done) => setTimeout(done, 10))
      const pruning = child(dir, no, "accept", "shapes/button", "--look", "light", "--by", "agentA")
      await Promise.race([pruning, new Promise((done) => setTimeout(done, 2000))])
      writeFileSync(release, "")
      await Promise.all([judging, pruning])
      const looks = gold(dir).looks
      expect(looks["dark"]?.overrode?.map((each) => each.reason), `round ${String(round)}`).toEqual(["no"])
      const rules = Object.keys(book()["gate"]?.[looks["light"]?.data ?? ""] ?? {}).length
      expect(rules, `round ${String(round)}`).toBeGreaterThan(0)
      for (const judge of ["cheap", "gate"]) {
        for (const look of ["light", "dark"]) expect(Object.keys(book()[judge]?.[looks[look]?.data ?? ""] ?? {}), `round ${String(round)}: ${judge}'s answers on ${look}`).toHaveLength(rules)
      }
    }
  }, 120_000)

  it("lose no answer and no round when two evals ask at once", async () => {
    const dir = project({ "skiair.config.mjs": config }, exampleDir)
    await run(dir, "accept", "shapes/button", "--by", "start")
    for (let round = 1; round <= 3; round++) {
      label(dir, round)
      calls(dir)
      await Promise.all([child(dir, {}, "eval", "shapes/button", "--look", "light"), child(dir, {}, "eval", "shapes/button", "--look", "dark")])
      expect(calls(dir), `round ${String(round)}`).toEqual(["cheap", "cheap"])
      const accepted = await run(dir, "accept", "shapes/button")
      expect(accepted.code, accepted.out).toBe(0)
      expect(calls(dir), `round ${String(round)}: accept asks only the gate judge`).toEqual(["gate"])
      expect(gold(dir).rounds, `round ${String(round)}`).toBe(3)
    }
  }, 60_000)
})
