import { spawn, spawnSync } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { git, project } from "./fixture.ts"

const entry = pathToFileURL(path.join(import.meta.dirname, "index.ts")).href
const lockModule = pathToFileURL(path.join(import.meta.dirname, "lock.ts")).href
const png = path.join(import.meta.dirname, "png.ts")

type Outcome = { readonly code: number; readonly out: string }
type Command = { readonly args: readonly string[]; readonly after?: string }
type Together = { readonly outcomes: Record<string, Outcome>; readonly drift: readonly string[]; readonly left: readonly string[] }

const together = (cwd: string, commands: Readonly<Record<string, Command>>, env: Readonly<Record<string, string>> = {}): Together => {
  const script = `import { existsSync } from "node:fs"
import { runCli } from ${JSON.stringify(entry)}
const commands = ${JSON.stringify(commands)}
const look = () => JSON.stringify({ cwd: process.cwd(), env: Object.entries(process.env).sort(), signals: ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => process.listenerCount(signal)) })
const before = look()
const drift = new Set()
let running = true
const watch = (async () => { while (running) { const now = look(); if (now !== before) drift.add(now); await new Promise((resolve) => setTimeout(resolve, 2)) } })()
const outcomes = await Promise.all(Object.entries(commands).map(async ([name, { args, after }]) => {
  if (after !== undefined) while (!existsSync(after)) await new Promise((resolve) => setTimeout(resolve, 5))
  const out = []
  const code = await runCli(args, { out: (line) => out.push(line), err: (line) => out.push(line) }, { cwd: process.cwd(), now: () => new Date("2026-12-07T09:00:00Z") })
  return [name, { code, out: out.join("\\n") }]
}))
running = false
await watch
if (look() !== before) drift.add(look())
await new Promise((resolve) => setImmediate(resolve))
const left = process.getActiveResourcesInfo().filter((kind) => !["TTYWrap", "PipeWrap", "FSReqCallback"].includes(kind))
console.log(JSON.stringify({ outcomes: Object.fromEntries(outcomes), drift: [...drift], left }))`
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd, encoding: "utf8", env: { ...process.env, ...env }, timeout: 50_000 })
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as Together
}

const alone = (cwd: string, args: readonly string[]): Outcome => together(cwd, { alone: { args } }).outcomes["alone"] as Outcome

const commit = (dir: string, what: string): void => {
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", what)
}

const paint = `import { encodePng, decodePng } from ${JSON.stringify(pathToFileURL(png).href)}
import { readFileSync } from "node:fs"
import path from "node:path"
const png = (c) => { const rgba = new Uint8Array(4 * 4 * 4); for (let i = 0; i < 16; i++) rgba.set([...c, 255], i * 4); return encodePng({ width: 4, height: 4, rgba }) }
const red = (dir, name) => { const { rgba } = decodePng(readFileSync(path.join(dir, "images", name + ".png"))); let sum = 0; for (let i = 0; i < rgba.length; i += 4) sum += rgba[i]; return sum / (rgba.length / 4) }
const pickRed = (batch) => Object.fromEntries(batch.pairs.map((pair) => { const [l, r] = [red(batch.dir, pair.left), red(batch.dir, pair.right)]; return [pair.pair, { pick: Math.abs(l - r) < 3 ? "same" : l > r ? "left" : "right", evidence: "the redder of the two images in " + pair.pair }] }))
const yes = async (batch) => { const out = {}; for (const ask of batch.asks) (out[ask.image] ??= {})[ask.rule] = { answer: "yes", evidence: "I see " + ask.image + " meet " + ask.rule + " plainly" }; return out }
const judge = (id, vendor, loop) => ({ id, vendor, ...(loop ? { loop } : {}), run: async (batch) => { await new Promise((resolve) => setTimeout(resolve, 300)); return yes(batch) }, compare: async (batch) => pickRed(batch) })
const inBase = import.meta.dirname.includes("skiair-base-")
`

const accepted = (dir: string): void => {
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `import { runCli } from ${JSON.stringify(entry)}\nprocess.exitCode = await runCli(["accept", "*", "--by", "setup"], { out: () => {}, err: () => {} })`], { cwd: dir })
  expect(run.status).toBe(0)
}

describe("two commands at once in one process", { timeout: 90_000 }, () => {
  it("check sees today's tree while compare draws the base, and compare leaves the folder, the environment and the signal handlers as they were", () => {
    const dir = project({
      ".gitignore": ".skiair\nbase-drawing\n",
      "unit.json": '{"c":[20,20,20]}',
      "skiair.config.mjs": `import { writeFileSync } from "node:fs"
${paint}
export default { plants: [], judges: [judge("a", "v1"), judge("b", "v2")], adapter: { units: () => [{ id: "u" }, { id: "v" }], looks: () => [{ id: "a" }],
  draw: async (unit) => {
    if (inBase && unit.id === "u") { writeFileSync(process.env.SKIAIR_TEST_MARK, ""); await new Promise((resolve) => setTimeout(resolve, 2000)) }
    const c = JSON.parse(readFileSync("unit.json", "utf8")).c
    return { data: { c }, image: async () => png(c) }
  } } }
`,
    })
    accepted(dir)
    commit(dir, "gold")
    writeFileSync(path.join(dir, "unit.json"), '{"c":[220,20,20]}')
    const mark = path.join(dir, "base-drawing")
    const { outcomes, drift, left } = together(dir, { compare: { args: ["compare", "u", "--seed", "1"] }, check: { args: ["check", "v"], after: mark } }, { SKIAIR_TEST_MARK: mark })
    expect(outcomes["check"]?.code, outcomes["check"]?.out).toBe(1)
    expect(outcomes["check"]?.out).toMatch(/changed\s+v\s+a/)
    expect(outcomes["compare"]?.out).toMatch(/u\s+a\s+better/)
    expect(drift).toEqual([])
    expect(left).toEqual([])
  })

  it("two compares on different bases each give the verdict they give alone", () => {
    const dir = project({
      ".gitignore": ".skiair\n",
      "unit.json": '{"c":[20,20,20]}',
      "skiair.config.mjs": `${paint}
export default { plants: [], judges: [judge("a", "v1"), judge("b", "v2")], adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }],
  draw: async () => {
    if (inBase) await new Promise((resolve) => setTimeout(resolve, 1000))
    const c = JSON.parse(readFileSync("unit.json", "utf8")).c
    return { data: { c }, image: async () => png(c) }
  } } }
`,
    })
    const pale = git(dir, "rev-parse", "HEAD").trim()
    writeFileSync(path.join(dir, "unit.json"), '{"c":[240,20,20]}')
    commit(dir, "red")
    const red = git(dir, "rev-parse", "HEAD").trim()
    writeFileSync(path.join(dir, "unit.json"), '{"c":[130,20,20]}')
    const commands = { pale: { args: ["compare", "u", "--base", pale, "--seed", "1"] }, red: { args: ["compare", "u", "--base", red, "--seed", "1"] } }
    const { outcomes, drift, left } = together(dir, commands)
    for (const [name, command] of Object.entries(commands)) expect(outcomes[name], name).toEqual(alone(dir, command.args))
    expect(outcomes["pale"]?.out).toMatch(/u\s+a\s+better/)
    expect(outcomes["red"]?.out).toMatch(/u\s+a\s+worse/)
    expect(drift).toEqual([])
    expect(left).toEqual([])
  })

  it("eval and accept of one unit at once each give the verdict they give alone", () => {
    const files = {
      ".gitignore": ".skiair\n",
      "card.json": JSON.stringify({ job: "A red square.", rules: [{ id: "r1", rule: "Is it red?" }, { id: "r2", rule: "Is it square?" }, { id: "r3", rule: "Is it filled?" }], measures: [] }),
      "skiair.config.mjs": `${paint}
export default { judges: [judge("loop", "v1", true), judge("gate", "v2")], adapter: { units: () => [{ id: "u" }, { id: "w" }], looks: () => [{ id: "a" }, { id: "b" }],
  draw: () => ({ data: { c: 1 }, image: async () => png([200, 20, 20]) }),
  card: () => JSON.parse(readFileSync(new URL("card.json", import.meta.url), "utf8")) } }
`,
    }
    const first = project(files)
    const lone = { eval: alone(first, ["eval", "u"]), accept: alone(first, ["accept", "u"]) }
    const second = project(files)
    const { outcomes, drift, left } = together(second, { eval: { args: ["eval", "u"] }, accept: { args: ["accept", "u"] }, other: { args: ["accept", "w"] } })
    expect(outcomes["eval"]?.code).toBe(lone.eval.code)
    expect(outcomes["accept"]?.code).toBe(lone.accept.code)
    expect(outcomes["accept"]?.out).toContain("judged  u  every rule passed with 2 vendors or more")
    expect(outcomes["other"]?.out).toContain("judged  w  every rule passed with 2 vendors or more")
    expect(outcomes["eval"]?.out.split("\n").at(-1)).toBe(lone.eval.out.split("\n").at(-1))
    expect(drift).toEqual([])
    expect(left).toEqual([])
  })

  it("a command waiting on another process's gold lock does not time out another command's drawings", async () => {
    const dir = project({
      ".gitignore": ".skiair\nheld\n",
      "skiair.config.mjs": `${paint}
export default { timeoutSeconds: 2, adapter: { units: () => [{ id: "u" }, { id: "v" }], looks: () => [{ id: "a" }],
  draw: async (unit) => { if (unit.id === "v") await new Promise((resolve) => setTimeout(resolve, 1000)); return { data: { c: unit.id, n: readFileSync(new URL("n.txt", import.meta.url), "utf8") }, image: async () => png([1, 2, 3]) } } } }
`,
      "n.txt": "1",
    })
    accepted(dir)
    writeFileSync(path.join(dir, "n.txt"), "2")
    accepted(dir)
    writeFileSync(path.join(dir, "n.txt"), "3")
    const gold = path.join(dir, "skiair", "u.gold.json")
    const holder = spawn(process.execPath, ["--input-type=module", "-e", `import { writeFileSync } from "node:fs"
import { lockGold } from ${JSON.stringify(lockModule)}
lockGold(${JSON.stringify(dir)}, ${JSON.stringify(gold)}, () => { writeFileSync(${JSON.stringify(path.join(dir, "held"))}, ""); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000) })`], { stdio: "inherit" })
    const ended = new Promise((resolve) => holder.on("exit", resolve))
    while (!existsSync(path.join(dir, "held"))) await new Promise((resolve) => setTimeout(resolve, 10))
    const { outcomes } = together(dir, { accept: { args: ["accept", "u", "--by", "again"] }, check: { args: ["check", "v"] } })
    await ended
    expect(outcomes["check"]).toEqual({ code: 1, out: expect.stringMatching(/^changed {2}v {2}a\n/) as unknown as string })
    expect(outcomes["accept"]?.code, outcomes["accept"]?.out).toBe(0)
  })
})
