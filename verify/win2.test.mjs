import { execFileSync, spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"

const win = process.platform === "win32"
const repo = path.join(import.meta.dirname, "..")
const bin = path.join(repo, "bin", "skiair.js")
const exampleDir = path.join(repo, "examples", "shapes")
const src = (name) => JSON.stringify(pathToFileURL(path.join(repo, "src", name)).href)
const seen = (tag, value) => console.log(`VERIFY ${tag} ${JSON.stringify(value)}`)
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (check, ms, what) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await pause(10)
  }
}
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" })
const proc = (args, cwd, env = {}) => {
  const child = spawn(args[0], args.slice(1), { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] })
  let out = ""
  let err = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  child.stderr.on("data", (chunk) => (err += chunk))
  const done = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal, out: out.trimEnd(), err: err.trimEnd() })))
  return { child, done }
}
const cli = (cwd, ...args) => proc([process.execPath, bin, ...args], cwd).done
const killTree = (pid) => {
  if (win) execFileSync("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore" })
  else process.kill(pid, "SIGKILL")
}
const killOne = (pid) => {
  if (win) execFileSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "ignore" })
  else process.kill(pid, "SIGKILL")
}

const judged = `import { adapter } from "./adapter.ts"
const judge = (id, vendor) => ({
  id,
  vendor,
  run: async (batch) => {
    const out = {}
    for (const ask of batch.asks) (out[ask.image] ??= {})[ask.rule] = { answer: "yes", evidence: id + " sees " + ask.rule + " on " + ask.image + " clearly" }
    return out
  },
  compare: async (batch) => Object.fromEntries(batch.pairs.map((pair) => [pair.pair, { pick: "same", evidence: id + " sees " + pair.pair + " as equal here" }])),
})
const base = { adapter, heldShare: 0, judges: [judge("cheap", "acme"), judge("gate", "globex")] }
const slow = { ...adapter, draw: (unit, look) => { if (process.cwd().includes("skiair-base-")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000); return adapter.draw(unit, look) } }
export default { ...base, adapter: slow }
`

const example = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "skv2-"))
  cpSync(exampleDir, dir, { recursive: true, filter: (file) => !["skiair", ".skiair", "node_modules"].includes(path.basename(file)) || path.dirname(file) !== exampleDir })
  writeFileSync(path.join(dir, "skiair.config.mjs"), judged)
  writeFileSync(path.join(dir, ".gitignore"), ".skiair\n")
  git(dir, "init", "-q", "-b", "main")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}

const label = (dir, text) => {
  const file = path.join(dir, "units", "button.json")
  writeFileSync(file, readFileSync(file, "utf8").replace(/"label": "[^"]*"/, `"label": "${text}"`))
}

describe("A: a user's worktree whose folder is away", () => {
  it("keeps its record through compare, compares killed at several points, and the next compare", async () => {
    const dir = example()
    expect((await cli(dir, "accept", "--all", "--by", "start")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    label(dir, "Away")
    const mine = path.join(mkdtempSync(path.join(tmpdir(), "skv2-drive-")), "tree")
    git(dir, "worktree", "add", "--quiet", "--detach", mine, "HEAD")
    writeFileSync(path.join(mine, "only-here.txt"), "only here\n")
    git(mine, "add", "only-here.txt")
    git(mine, "commit", "-qm", "only reachable from this worktree")
    const only = git(mine, "rev-parse", "HEAD").trim()
    const away = `${mine}-away`
    execFileSync(win ? "cmd" : "mv", win ? ["/c", "move", mine, away] : [mine, away], { stdio: "ignore" })
    const kept = () => git(dir, "worktree", "list", "--porcelain").includes(only)
    const fresh = () => rmSync(path.join(dir, ".skiair"), { recursive: true, force: true })
    const steps = [{ step: "start", kept: kept() }]
    fresh()
    const plain = await cli(dir, "compare", "shapes/button")
    steps.push({ step: "ordinary compare", code: plain.code, kept: kept() })
    for (const [at, how] of [[200, "tree"], [1500, "tree"], [3500, "tree"], [1500, "compare only"], [3500, "compare only"]]) {
      fresh()
      const started = proc([process.execPath, bin, "compare", "shapes/button"], dir)
      await pause(at)
      try {
        if (how === "tree") killTree(started.child.pid)
        else killOne(started.child.pid)
      } catch {
        steps.push({ step: `kill at ${String(at)} ms failed` })
      }
      await started.done
      await pause(4000)
      steps.push({ step: `killed at ${String(at)} ms, ${how}`, kept: kept() })
    }
    fresh()
    const next = await cli(dir, "compare", "shapes/button")
    steps.push({ step: "next compare", code: next.code, kept: kept(), scratch: git(dir, "worktree", "list").split("\n").filter((line) => line.includes("skiair-base-")).length })
    execFileSync(win ? "cmd" : "mv", win ? ["/c", "move", away, mine] : [away, mine], { stdio: "ignore" })
    let back
    try {
      back = git(mine, "rev-parse", "HEAD").trim() === only ? "same commit" : "other"
    } catch (error) {
      back = String(error.message).split("\n")[0]
    }
    seen("A-away-worktree", { steps, back })
    expect(steps.every((step) => step.kept !== false)).toBe(true)
    expect(back).toBe("same commit")
  }, 600_000)
})

const dataConfig = (store, extra = "", top = "") => `import { readFileSync } from "node:fs"
const looks = Array.from({ length: 12 }, (_, i) => ({ id: "l" + i }))
export default { ${top} adapter: { units: () => [{ id: "u" }], looks: () => looks, draw: (u, l) => ({ data: readFileSync(${JSON.stringify(store)} + "/" + l.id + ".txt", "utf8") })${extra} } }
`

const race = async (store, sides, rounds) => {
  for (let i = 0; i < 12; i++) writeFileSync(path.join(store, `l${String(i)}.txt`), "0")
  const first = await cli(sides[0].cwd, "accept", "--all", ...sides[0].args)
  expect(first.code, first.out + first.err).toBe(0)
  const lost = []
  for (let round = 1; round <= rounds; round++) {
    for (let i = 0; i < 12; i++) writeFileSync(path.join(store, `l${String(i)}.txt`), `r${String(round)}`)
    const outs = await Promise.all(Array.from({ length: 12 }, (_, i) => cli(sides[i % 2].cwd, "accept", "u", "--look", `l${String(i)}`, "--jobs", "1", ...sides[i % 2].args)))
    const said = outs.filter((out) => /^accepted/m.test(out.out)).length
    const checked = JSON.parse((await cli(sides[0].cwd, "check", "u", "--jobs", "1", "--json", ...sides[0].args)).out)
    const same = checked.results.filter((result) => result.status === "same").length
    if (said !== same) lost.push({ round, said, same })
  }
  return lost
}

describe("B: one gold file, two lock folders", () => {
  it("a gold folder shared by a link between two checkouts keeps every accepted look", async () => {
    const top = mkdtempSync(path.join(tmpdir(), "skv2-shared-"))
    const store = path.join(top, "store")
    mkdirSync(path.join(store, "gold"), { recursive: true })
    const sides = []
    for (const name of ["p1", "p2"]) {
      const dir = path.join(top, name)
      mkdirSync(dir)
      git(dir, "init", "-q")
      symlinkSync(path.join(store, "gold"), path.join(dir, "skiair"), win ? "junction" : "dir")
      writeFileSync(path.join(dir, "skiair.config.mjs"), dataConfig(store.replaceAll("\\", "/")))
      sides.push({ cwd: dir, args: [] })
    }
    const lost = await race(store, sides, 5)
    seen("B-shared-gold-folder", { rounds: 5, lost })
    expect(lost).toEqual([])
  }, 600_000)

  it("one gold file reached from two roots keeps every accepted look", async () => {
    const top = mkdtempSync(path.join(tmpdir(), "skv2-roots-"))
    const store = path.join(top, "store")
    const pkg = path.join(top, "p1", "pkg")
    mkdirSync(store, { recursive: true })
    mkdirSync(pkg, { recursive: true })
    git(path.join(top, "p1"), "init", "-q")
    const goldDir = path.join(pkg, "skiair").replaceAll("\\", "/")
    writeFileSync(path.join(pkg, "skiair.config.mjs"), dataConfig(store.replaceAll("\\", "/"), `, goldPath: (u) => ${JSON.stringify(goldDir)} + "/" + u.id + ".gold.json"`, `gold: ["**/*.gold.json"],`))
    const config = path.join(pkg, "skiair.config.mjs")
    const lost = await race(store, [{ cwd: pkg, args: ["--config", config] }, { cwd: pkg, args: ["--config", config, "--root", path.join(top, "p1")] }], 5)
    seen("B-two-roots", { rounds: 5, lost })
    expect(lost).toEqual([])
  }, 600_000)

  it("deleting .skiair while a holder is inside lets no second holder in", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skv2-del-"))
    mkdirSync(path.join(dir, "skiair"))
    writeFileSync(path.join(dir, "skiair", "u.gold.json"), "{}")
    const log = path.join(dir, "log")
    writeFileSync(log, "")
    const holder = path.join(dir, "holder.mjs")
    writeFileSync(
      holder,
      `import { appendFileSync } from "node:fs"
import { lockGold } from ${src("lock.ts")}
const [root, gold, ms, tag, log] = process.argv.slice(2)
lockGold(root, gold, () => { appendFileSync(log, "enter " + tag + " " + Date.now() + "\\n"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms)); appendFileSync(log, "leave " + tag + " " + Date.now() + "\\n") })
`,
    )
    const gold = path.join(dir, "skiair", "u.gold.json")
    const results = {}
    for (const how of ["rm .skiair", "rm .skiair/locks", "git clean"]) {
      writeFileSync(log, "")
      if (how === "git clean") {
        git(dir, "init", "-q")
        writeFileSync(path.join(dir, ".gitignore"), ".skiair\n")
      }
      const one = proc([process.execPath, holder, dir, gold, "4000", "one", log], dir)
      await until(() => readFileSync(log, "utf8").includes("enter one"), 30_000, "holder one inside")
      let removal = "ok"
      try {
        if (how === "git clean") git(dir, "clean", "-fdxq", "-e", "holder.mjs", "-e", "log", "-e", "skiair")
        else rmSync(path.join(dir, how === "rm .skiair" ? ".skiair" : ".skiair/locks"), { recursive: true, force: true })
      } catch (error) {
        removal = String(error.code ?? error.message).split("\n")[0]
      }
      const two = await proc([process.execPath, holder, dir, gold, "100", "two", log], dir).done
      await one.done
      const times = Object.fromEntries(readFileSync(log, "utf8").trim().split("\n").map((line) => line.split(" ")).map(([what, tag, at]) => [what + tag, Number(at)]))
      results[how] = { removal, two: two.code, overlapMs: times.entertwo < times.leaveone ? times.leaveone - times.entertwo : 0 }
    }
    seen("B-delete-under-holder", results)
    expect(Object.values(results).every((result) => result.overlapMs === 0)).toBe(true)
  }, 300_000)
})
