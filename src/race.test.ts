import { execFile, spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { exampleDir, git, node, project, run } from "./fixture.ts"

const module = (name: string): string => JSON.stringify(pathToFileURL(path.join(import.meta.dirname, name)).href)
const entry = module("index.ts")
const rounds = Number(process.env["SKIAIR_RACE_ROUNDS"] ?? "3")
const windows = process.platform === "win32"

const until = async (done: () => boolean): Promise<void> => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5))
}

const exited = (child: ReturnType<typeof spawn>): Promise<unknown> => new Promise((resolve) => child.on("exit", resolve))

const contender = (dir: string, id: number, total: number): string => `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { lockGold } from ${module("gold.ts")}
import { replace } from ${module("files.ts")}
const dir = ${JSON.stringify(dir)}
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
for (let round = 1; round <= ${String(total)}; round++) {
  while (!existsSync(path.join(dir, "go-" + round))) sleep(1)
  writeFileSync(path.join(dir, "waiting-" + round + "-${String(id)}"), "")
  lockGold(path.join(dir, "u.gold.json"), () => {
    appendFileSync(path.join(dir, "log"), "enter ${String(id)}\\n")
    const count = Number(readFileSync(path.join(dir, "count"), "utf8"))
    sleep(1)
    replace(dir, path.join(dir, "count"), String(count + 1))
    appendFileSync(path.join(dir, "log"), "leave ${String(id)}\\n")
  })
  writeFileSync(path.join(dir, "done-" + round + "-${String(id)}"), "")
}
`

const holder = (dir: string, round: number): string => `import { writeFileSync } from "node:fs"
import { lockGold } from ${module("gold.ts")}
lockGold(${JSON.stringify(path.join(dir, "u.gold.json"))}, () => {
  writeFileSync(${JSON.stringify(path.join(dir, `held-${String(round)}`))}, "")
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600000)
})
`

describe("the gold lock across processes", () => {
  it("lets one process at a time take over from a holder killed while holding, and loses no write", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-race-"))
    const contenders = 6
    writeFileSync(path.join(dir, "count"), "0")
    const running = Array.from({ length: contenders }, (_, id) => {
      const script = path.join(dir, `contender-${String(id)}.mjs`)
      writeFileSync(script, contender(dir, id, rounds))
      const child = spawn(process.execPath, [script], { stdio: "inherit" })
      return { child, ended: exited(child) }
    })
    const all = (prefix: string, round: number): boolean => Array.from({ length: contenders }, (_, id) => `${prefix}-${String(round)}-${String(id)}`).every((name) => existsSync(path.join(dir, name)))
    for (let round = 1; round <= rounds; round++) {
      const script = path.join(dir, `holder-${String(round)}.mjs`)
      writeFileSync(script, holder(dir, round))
      const held = spawn(process.execPath, [script], { stdio: "inherit" })
      const gone = exited(held)
      await until(() => existsSync(path.join(dir, `held-${String(round)}`)))
      if (round % 2 === 1) {
        held.kill("SIGKILL")
        await gone
        writeFileSync(path.join(dir, `go-${String(round)}`), "")
      } else {
        writeFileSync(path.join(dir, `go-${String(round)}`), "")
        await until(() => all("waiting", round))
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(readFileSync(path.join(dir, "log"), "utf8").split("\n").filter(Boolean).length, `round ${String(round)}: a live holder is never taken over`).toBe((round - 1) * contenders * 2)
        held.kill("SIGKILL")
        await gone
      }
      await until(() => all("done", round))
    }
    await Promise.all(running.map((each) => each.ended))
    const log = readFileSync(path.join(dir, "log"), "utf8").split("\n").filter(Boolean)
    const overlaps = log.filter((line, index) => (index % 2 === 0 ? !line.startsWith("enter ") : line !== log[index - 1]?.replace("enter", "leave")))
    expect(overlaps, "lines where two processes held the lock at once").toEqual([])
    expect(log).toHaveLength(rounds * contenders * 2)
    expect(Number(readFileSync(path.join(dir, "count"), "utf8")), "writes kept").toBe(rounds * contenders)
    expect(readdirSync(dir).filter((name) => name.includes(".lock") || name.endsWith(".tmp"))).toEqual([])
  }, Math.max(120_000, rounds * 3_000))
})

const judged = `import { appendFileSync } from "node:fs"
import { adapter } from "./adapter.ts"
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
export default { adapter, heldShare: 0, judges: [judge("cheap", "acme"), judge("gate", "globex")] }
`

const label = (dir: string, text: string): void => {
  const file = path.join(dir, "units", "button.json")
  writeFileSync(file, readFileSync(file, "utf8").replace(/"label": "[^"]*"/, `"label": "${text}"`))
}

const whole = (dir: string): string[] => {
  const folder = path.join(dir, "skiair", "shapes")
  return readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const text = readFileSync(path.join(folder, name), "utf8")
      try {
        const parsed = JSON.parse(text) as { skiair?: string }
        return parsed.skiair === "gold 1" || parsed.skiair === "answers 1" ? [] : [`${name} carries no skiair line`]
      } catch {
        return [`${name} is not whole: ${JSON.stringify(text.slice(-40))}`]
      }
    })
}

const killer = (at: number, counted: string): string => `import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
const write = fs.writeFileSync
let count = 0
const step = () => { if (++count === ${String(at)}) process.kill(process.pid, "SIGKILL") }
for (const name of ["writeFileSync", "renameSync", "linkSync", "unlinkSync", "rmSync", "copyFileSync", "appendFileSync"]) {
  const real = fs[name]
  fs[name] = (...args) => { step(); return real(...args) }
}
const open = fs.openSync
fs.openSync = (file, flags, ...rest) => {
  if (typeof flags === "number" ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0 : /[wa+]/.test(String(flags ?? "r"))) step()
  return open(file, flags, ...rest)
}
syncBuiltinESMExports()
process.on("exit", () => write(${JSON.stringify(counted)}, String(count)))
const { runCli } = await import(${entry})
process.exitCode = await runCli(process.argv.slice(1), { out: () => {}, err: () => {} })
`

describe("a process killed at each write", () => {
  it("leaves every gold and answers file whole, and the next accept neither waits nor loses anything", async () => {
    const dir = project({ "skiair.config.mjs": judged, ".gitignore": ".skiair\n" }, exampleDir)
    const button = "shapes/button"
    expect((await run(dir, "accept", button, "--by", "Ana")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    const counted = path.join(dir, "..", `${path.basename(dir)}-count`)
    const script = (at: number): string[] => ["--input-type=module", "-e", killer(at, counted), "accept", button, "--by", "Ben", "--jobs", "1"]
    const fresh = (): void => {
      git(dir, "checkout", "-q", "--", ".")
      git(dir, "clean", "-qfdx")
      label(dir, "Save it now")
      rmSync(counted, { force: true })
    }
    fresh()
    expect(spawnSync(process.execPath, script(0), { cwd: dir }).status).toBe(0)
    const writes = Number(readFileSync(counted, "utf8"))
    expect(writes).toBeGreaterThan(3)
    const points = windows ? Array.from({ length: writes }, (_, index) => index + 1) : [1, Math.ceil(writes / 2), writes]
    let killed = 0
    for (const at of points) {
      const when = `killed before write ${String(at)} of ${String(writes)}`
      fresh()
      spawnSync(process.execPath, script(at), { cwd: dir })
      if (!existsSync(counted)) killed++
      expect(whole(dir), when).toEqual([])
      const shapes = path.join(dir, "skiair", "shapes")
      const left = readdirSync(shapes).filter((name) => !name.endsWith(".json"))
      expect(left.filter((name) => !/\.json\.(?:(?:judging\.)?lock|(?:lock\.)?\d+\.\d+\.\d+\.tmp)$/.test(name)), when).toEqual([])
      const old = new Date(Date.now() - 60_000)
      for (const name of left) utimesSync(path.join(shapes, name), old, old)
      const started = Date.now()
      const again = node(dir, "accept", button, "--by", "Ben")
      expect(again.code, `${when}: ${again.out} ${again.err}`).toBe(0)
      expect(Date.now() - started, when).toBeLessThan(10_000)
      const gold = JSON.parse(readFileSync(path.join(dir, "skiair", "shapes", "button.gold.json"), "utf8")) as { looks: Record<string, { by: string }> }
      expect([gold.looks["light"]?.by, gold.looks["dark"]?.by], when).toEqual(["Ben", "Ben"])
      expect((await run(dir, "check", button)).code, when).toBe(0)
      expect(readdirSync(shapes).filter((name) => !name.endsWith(".json") && !name.endsWith(".judging.lock")), `${when}: left beside gold after the next accept`).toEqual([])
    }
    expect(killed, "runs that were killed").toBeGreaterThanOrEqual(points.length - 2)
  }, 300_000)
})

const child = (dir: string, ...args: string[]) =>
  promisify(execFile)(process.execPath, ["--input-type=module", "-e", `import { runCli } from ${entry}\nprocess.exitCode = await runCli(process.argv.slice(1), { out: () => {}, err: (line) => console.error(line) })`, ...args, "--jobs", "1"], { cwd: dir }).then(
    () => 0,
    (error: { code?: number; stderr?: string }) => (error.code === 1 ? 1 : `exit ${String(error.code)}: ${error.stderr ?? ""}`),
  )

describe("eval, accept and compare of one unit at once", () => {
  it("keep every accepted look and every answer file whole, round after round", async () => {
    const dir = project({ "skiair.config.mjs": judged, ".gitignore": ".skiair\n" }, exampleDir)
    const button = "shapes/button"
    expect((await run(dir, "accept", button, "--by", "start")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    for (let round = 1; round <= (windows ? 20 : 3); round++) {
      label(dir, `Save v${String(round)}`)
      const codes = await Promise.all([
        child(dir, "accept", button, "--look", "light", "--by", "agentA"),
        child(dir, "accept", button, "--look", "dark", "--by", "agentB"),
        child(dir, "eval", button),
        child(dir, "compare", button, "--seed", String(round)),
      ])
      expect(codes.filter((code) => typeof code === "string"), `round ${String(round)}`).toEqual([])
      expect(codes.slice(0, 2), `round ${String(round)}`).toEqual([0, 0])
      expect(whole(dir), `round ${String(round)}`).toEqual([])
      const gold = JSON.parse(readFileSync(path.join(dir, "skiair", "shapes", "button.gold.json"), "utf8")) as { looks: Record<string, { by: string }> }
      expect([gold.looks["light"]?.by, gold.looks["dark"]?.by], `round ${String(round)}`).toEqual(["agentA", "agentB"])
      expect((await run(dir, "check", button)).out, `round ${String(round)}`).toBe("2 drawings in 1 units: all same as gold")
      expect(readdirSync(path.join(dir, "skiair", "shapes")).filter((name) => !name.endsWith(".json")), `round ${String(round)}`).toEqual([])
      expect(git(dir, "worktree", "list").trim().split("\n"), `round ${String(round)}`).toHaveLength(1)
    }
  }, 600_000)
})
