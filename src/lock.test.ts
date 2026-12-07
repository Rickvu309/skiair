import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { describe, expect, it } from "vitest"
import { exampleDir, git, node, project } from "./fixture.ts"
import { goldLock } from "./lock.ts"

const contender = `import { workerData } from "node:worker_threads"
import { lockGold } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "gold.ts")).href)}
const { dir, file, rounds, shared } = workerData
const state = new Int32Array(shared)
for (let round = 1; round <= rounds; round++) {
  while (Atomics.load(state, 0) < round) Atomics.wait(state, 0, round - 1, 50)
  lockGold(dir, file, () => {
    if (Atomics.add(state, 1, 1) > 0) Atomics.add(state, 2, 1)
    const end = Date.now() + 1
    while (Date.now() < end);
    Atomics.sub(state, 1, 1)
  })
  Atomics.add(state, 3, 1)
  Atomics.notify(state, 3)
}
`

const deadHolder = (pid: number | undefined): string =>
  JSON.stringify({
    host: hostname(),
    pid,
    holding: "stale",
    platform: process.platform,
    ...(process.platform === "linux" ? { boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(), ns: readlinkSync("/proc/self/ns/pid"), start: "1" } : {}),
  })

describe("the gold lock", () => {
  it("lets exactly one of several contenders take over a stale lock, and never removes a live one", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-lock-"))
    const script = path.join(dir, "contender.mjs")
    writeFileSync(script, contender)
    const file = path.join(dir, "u.gold.json")
    const dead = spawnSync(process.execPath, ["-e", ""]).pid
    const shared = new SharedArrayBuffer(16)
    const state = new Int32Array(shared)
    const contenders = 6
    const rounds = 150
    const workers = Array.from({ length: contenders }, () => new Worker(script, { workerData: { dir, file, rounds, shared } }))
    const ended = workers.map((worker) => new Promise((done, fail) => worker.on("exit", done).on("error", fail)))
    for (let round = 1; round <= rounds; round++) {
      writeFileSync(goldLock(dir, file), deadHolder(dead))
      Atomics.store(state, 0, round)
      Atomics.notify(state, 0)
      while (Atomics.load(state, 3) < round * contenders) await new Promise((done) => setTimeout(done, 1))
    }
    await Promise.all(ended)
    expect(state[2], "times two contenders held the lock at once").toBe(0)
    expect(readdirSync(dir).sort()).toEqual([".skiair", "contender.mjs"])
    expect(readdirSync(path.join(dir, ".skiair", "locks"))).toEqual([])
    expect(existsSync(path.join(dir, ".skiair", "tmp")) ? readdirSync(path.join(dir, ".skiair", "tmp")) : []).toEqual([])
  }, 60_000)

  it("never takes over a lock held from another host, whatever its pid, and waits for it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-lock-"))
    const script = path.join(dir, "waiter.mjs")
    writeFileSync(
      script,
      `import { parentPort } from "node:worker_threads"
import { lockGold } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "gold.ts")).href)}
parentPort.postMessage("waiting")
lockGold(${JSON.stringify(dir)}, ${JSON.stringify(path.join(dir, "u.gold.json"))}, () => parentPort.postMessage(Date.now()))
`,
    )
    const dead = spawnSync(process.execPath, ["-e", ""]).pid
    const lock = goldLock(dir, path.join(dir, "u.gold.json"))
    writeFileSync(lock, `elsewhere.example ${String(dead)} 7f3c`)
    const worker = new Worker(script)
    const messages: unknown[] = []
    const got = new Promise<number>((done) => worker.on("message", (message) => (messages.push(message), typeof message === "number" && done(message))))
    while (messages.length === 0) await new Promise((done) => setTimeout(done, 5))
    await new Promise((done) => setTimeout(done, 300))
    const removed = Date.now()
    rmSync(lock, { maxRetries: 50, retryDelay: 10 })
    expect(await got).toBeGreaterThanOrEqual(removed)
    await worker.terminate()
  })
})

const gold = JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "gold.ts")).href)

const as = (platform: string | undefined): string => (platform === undefined ? "" : `Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} })\n`)

const holder = (file: string, ms: number, platform?: string): string => `${as(platform)}import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
const readlink = fs.readlinkSync
fs.readlinkSync = (where, ...rest) => (String(where) === "/proc/self/ns/pid" ? "pid:[1]" : readlink(where, ...rest))
syncBuiltinESMExports()
Object.defineProperty(process, "pid", { value: 4000000 })
const { lockGold } = await import(${gold})
lockGold(${JSON.stringify(path.dirname(file))}, ${JSON.stringify(file)}, () => {
  fs.writeFileSync(${JSON.stringify(`${file}.held`)}, String(Date.now()))
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${String(ms)})
  fs.writeFileSync(${JSON.stringify(`${file}.done`)}, String(Date.now()))
})
`

const waiter = (file: string, platform?: string): string => `${as(platform)}const { lockGold } = await import(${gold})
const started = Date.now()
try {
  lockGold(${JSON.stringify(path.dirname(file))}, ${JSON.stringify(file)}, () => console.log(JSON.stringify({ entered: Date.now(), started })))
} catch (error) {
  console.log(JSON.stringify({ failed: error.message, after: Date.now() - started }))
}
`

const until = async (done: () => boolean): Promise<void> => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 10))
}

describe("a lock whose holder skiair cannot see", () => {
  it.runIf(process.platform === "linux")("is never taken over while its holder lives in another pid namespace on a host of the same name", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-lock-"))
    const file = path.join(dir, "u.gold.json")
    writeFileSync(path.join(dir, "holder.mjs"), holder(file, 1500))
    writeFileSync(path.join(dir, "waiter.mjs"), waiter(file))
    const held = spawn(process.execPath, [path.join(dir, "holder.mjs")], { stdio: "inherit" })
    const ended = new Promise((resolve) => held.on("exit", resolve))
    await until(() => existsSync(`${file}.held`))
    const waited = spawnSync(process.execPath, [path.join(dir, "waiter.mjs")], { encoding: "utf8" })
    await ended
    const got = JSON.parse(waited.stdout.trim()) as { entered?: number }
    expect(got.entered, waited.stdout + waited.stderr).toBeGreaterThanOrEqual(Number(readFileSync(`${file}.done`, "utf8")))
  })

  it.skipIf(process.platform === "win32")("is taken over on macOS, which gives no pid namespace, when no process on this host has the holder's pid", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-lock-"))
    const file = path.join(dir, "u.gold.json")
    writeFileSync(path.join(dir, "holder.mjs"), holder(file, 1500, "darwin"))
    writeFileSync(path.join(dir, "waiter.mjs"), waiter(file, "darwin"))
    const held = spawn(process.execPath, [path.join(dir, "holder.mjs")], { stdio: "inherit" })
    const ended = new Promise((resolve) => held.on("exit", resolve))
    await until(() => existsSync(`${file}.held`))
    const waited = spawnSync(process.execPath, [path.join(dir, "waiter.mjs")], { encoding: "utf8" })
    await ended
    const got = JSON.parse(waited.stdout.trim()) as { entered?: number }
    expect(got.entered, waited.stdout + waited.stderr).toBeLessThan(Number(readFileSync(`${file}.done`, "utf8")))
  })

  it("takes over at once an empty or unreadable lock that no skiair is writing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-lock-"))
    const file = path.join(dir, "u.gold.json")
    writeFileSync(path.join(dir, "waiter.mjs"), waiter(file))
    const old = new Date(Date.now() - 60_000)
    for (const text of ["", hostname()]) {
      writeFileSync(goldLock(dir, file), text)
      utimesSync(goldLock(dir, file), old, old)
      const started = Date.now()
      const waited = spawnSync(process.execPath, [path.join(dir, "waiter.mjs")], { encoding: "utf8" })
      expect(JSON.parse(waited.stdout.trim()), JSON.stringify(text)).toHaveProperty("entered")
      expect(Date.now() - started, JSON.stringify(text)).toBeLessThan(5000)
    }
  })

  it.runIf(process.platform === "linux")("takes over at once a lock from an earlier boot of this machine, even when its pid lives again, and never one that does not name this machine", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-lock-"))
    const file = path.join(dir, "u.gold.json")
    writeFileSync(path.join(dir, "waiter.mjs"), waiter(file))
    const machine = readFileSync("/etc/machine-id", "utf8").trim()
    const earlier = (extra: Record<string, string>): string =>
      JSON.stringify({ host: hostname(), pid: process.pid, holding: "before the reboot", platform: "linux", boot: "00000000-0000-4000-8000-000000000000", ns: readlinkSync("/proc/self/ns/pid"), start: "1", ...extra })
    writeFileSync(goldLock(dir, file), earlier({ machine }))
    const started = Date.now()
    const waited = spawnSync(process.execPath, [path.join(dir, "waiter.mjs")], { encoding: "utf8" })
    expect(JSON.parse(waited.stdout.trim())).toHaveProperty("entered")
    expect(Date.now() - started).toBeLessThan(5000)
    for (const text of [earlier({}), earlier({ machine: "0".repeat(32) })]) {
      writeFileSync(goldLock(dir, file), text)
      const waiting = spawn(process.execPath, [path.join(dir, "waiter.mjs")], { stdio: ["ignore", "pipe", "inherit"] })
      let out = ""
      waiting.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")))
      const ended = new Promise((resolve) => waiting.on("exit", resolve))
      await new Promise((resolve) => setTimeout(resolve, 1500))
      const removed = Date.now()
      rmSync(goldLock(dir, file))
      await ended
      expect((JSON.parse(out.trim()) as { entered: number }).entered, text).toBeGreaterThanOrEqual(removed)
    }
  })
})

const label = (dir: string, text: string): void => {
  const file = path.join(dir, "units", "button.json")
  writeFileSync(file, readFileSync(file, "utf8").replace(/"label": "[^"]*"/, `"label": "${text}"`))
}

const accepted = (): string => {
  const dir = project({ ".gitignore": ".skiair\n" }, exampleDir)
  expect(node(dir, "accept", "--all", "--by", "start").code).toBe(0)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "gold")
  return dir
}

const beside = (dir: string): string[] => readdirSync(path.join(dir, "skiair", "shapes")).filter((name) => !name.endsWith(".json"))

describe("skiair's own bookkeeping", () => {
  it("lives in .skiair, so git add -A stages none of it while a gold lock is held", async () => {
    const dir = accepted()
    const gold = path.join(dir, "skiair", "shapes", "button.gold.json")
    const marker = `${dir}-held`
    const holder = spawn(process.execPath, ["--input-type=module", "-e", `import { writeFileSync } from "node:fs"
import { lockGold } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "gold.ts")).href)}
lockGold(${JSON.stringify(dir)}, ${JSON.stringify(gold)}, () => { writeFileSync(${JSON.stringify(marker)}, ""); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000) })`], { stdio: "inherit" })
    const ended = new Promise((done) => holder.on("exit", done))
    while (!existsSync(marker)) await new Promise((done) => setTimeout(done, 10))
    expect(existsSync(goldLock(dir, gold))).toBe(true)
    const added = spawnSync("git", ["add", "-A"], { cwd: dir, encoding: "utf8" })
    expect(added.status, added.stderr).toBe(0)
    expect(git(dir, "status", "--porcelain")).toBe("")
    expect(beside(dir)).toEqual([])
    await ended
  })

  it("clears a temporary file whose writer is gone on the next start, and keeps a live writer's", () => {
    const dir = accepted()
    label(dir, "Save it now")
    const temps = path.join(dir, ".skiair", "tmp")
    mkdirSync(temps, { recursive: true })
    const gone = spawnSync(process.execPath, ["-e", ""]).pid ?? 0
    const old = new Date(Date.now() - 60_000)
    const left = path.join(temps, `${String(gone)}-0a1b2c3d.tmp`)
    const live = path.join(temps, `${String(process.pid)}-0a1b2c3d.tmp`)
    const fresh = path.join(temps, `${String(gone)}-4e5f6a7b.tmp`)
    for (const file of [left, live, fresh]) writeFileSync(file, "{")
    for (const file of [left, live]) utimesSync(file, old, old)
    const result = node(dir, "accept", "shapes/button", "--by", "next")
    expect(result.code, result.out + result.err).toBe(0)
    expect(readdirSync(temps).sort()).toEqual([path.basename(fresh), path.basename(live)].sort())
  })

  const shm = "/dev/shm"
  const otherDrive = process.platform === "linux" && existsSync(shm) && statSync(shm).dev !== statSync(tmpdir()).dev
  it.runIf(otherDrive)("refuses in one line to write gold when .skiair is on another file system, and leaves the gold as it was", () => {
    const dir = accepted()
    const gold = path.join(dir, "skiair", "shapes", "button.gold.json")
    const before = readFileSync(gold, "utf8")
    label(dir, "Save it elsewhere")
    rmSync(path.join(dir, ".skiair"), { recursive: true, force: true })
    symlinkSync(mkdtempSync(path.join(shm, "skiair-")), path.join(dir, ".skiair"))
    const result = node(dir, "accept", "shapes/button", "--by", "elsewhere")
    expect(result.code).toBe(1)
    expect(result.out).toContain(".skiair is on another file system than skiair/shapes, so skiair cannot write skiair/shapes/button.gold.json in one step")
    expect(result.out).not.toMatch(/^accepted/m)
    expect(readFileSync(gold, "utf8")).toBe(before)
    expect(beside(dir)).toEqual([])
  })
})
