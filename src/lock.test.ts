import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { describe, expect, it } from "vitest"

const contender = `import { workerData } from "node:worker_threads"
import { lockGold } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "gold.ts")).href)}
const { file, rounds, shared } = workerData
const state = new Int32Array(shared)
for (let round = 1; round <= rounds; round++) {
  while (Atomics.load(state, 0) < round) Atomics.wait(state, 0, round - 1, 50)
  lockGold(file, () => {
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
    const workers = Array.from({ length: contenders }, () => new Worker(script, { workerData: { file, rounds, shared } }))
    const ended = workers.map((worker) => new Promise((done, fail) => worker.on("exit", done).on("error", fail)))
    for (let round = 1; round <= rounds; round++) {
      writeFileSync(`${file}.lock`, deadHolder(dead))
      Atomics.store(state, 0, round)
      Atomics.notify(state, 0)
      while (Atomics.load(state, 3) < round * contenders) await new Promise((done) => setTimeout(done, 1))
    }
    await Promise.all(ended)
    expect(state[2], "times two contenders held the lock at once").toBe(0)
    expect(readdirSync(dir).sort()).toEqual(["contender.mjs"])
  }, 60_000)

  it("never takes over a lock held from another host, whatever its pid, and waits for it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-lock-"))
    const script = path.join(dir, "waiter.mjs")
    writeFileSync(
      script,
      `import { parentPort } from "node:worker_threads"
import { lockGold } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "gold.ts")).href)}
parentPort.postMessage("waiting")
lockGold(${JSON.stringify(path.join(dir, "u.gold.json"))}, () => parentPort.postMessage(Date.now()))
`,
    )
    const dead = spawnSync(process.execPath, ["-e", ""]).pid
    writeFileSync(path.join(dir, "u.gold.json.lock"), `elsewhere.example ${String(dead)} 7f3c`)
    const worker = new Worker(script)
    const messages: unknown[] = []
    const got = new Promise<number>((done) => worker.on("message", (message) => (messages.push(message), typeof message === "number" && done(message))))
    while (messages.length === 0) await new Promise((done) => setTimeout(done, 5))
    await new Promise((done) => setTimeout(done, 300))
    const removed = Date.now()
    rmSync(path.join(dir, "u.gold.json.lock"), { maxRetries: 50, retryDelay: 10 })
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
lockGold(${JSON.stringify(file)}, () => {
  fs.writeFileSync(${JSON.stringify(`${file}.held`)}, String(Date.now()))
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${String(ms)})
  fs.writeFileSync(${JSON.stringify(`${file}.done`)}, String(Date.now()))
})
`

const waiter = (file: string, platform?: string): string => `${as(platform)}const { lockGold } = await import(${gold})
const started = Date.now()
try {
  lockGold(${JSON.stringify(file)}, () => console.log(JSON.stringify({ entered: Date.now(), started })))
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
    writeFileSync(path.join(dir, "holder.mjs"), holder(file, 5000, "darwin"))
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
      writeFileSync(`${file}.lock`, text)
      utimesSync(`${file}.lock`, old, old)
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
    writeFileSync(`${file}.lock`, earlier({ machine }))
    const started = Date.now()
    const waited = spawnSync(process.execPath, [path.join(dir, "waiter.mjs")], { encoding: "utf8" })
    expect(JSON.parse(waited.stdout.trim())).toHaveProperty("entered")
    expect(Date.now() - started).toBeLessThan(5000)
    for (const text of [earlier({}), earlier({ machine: "0".repeat(32) }), earlier({ machine, boot: "" }), earlier({ machine, boot: "not a boot id" })]) {
      writeFileSync(`${file}.lock`, text)
      const waiting = spawn(process.execPath, [path.join(dir, "waiter.mjs")], { stdio: ["ignore", "pipe", "inherit"] })
      let out = ""
      waiting.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")))
      const ended = new Promise((resolve) => waiting.on("exit", resolve))
      await new Promise((resolve) => setTimeout(resolve, 1500))
      const removed = Date.now()
      rmSync(`${file}.lock`)
      await ended
      expect((JSON.parse(out.trim()) as { entered: number }).entered, text).toBeGreaterThanOrEqual(removed)
    }
  })

  it.runIf(process.platform === "linux")("waits 30 s on a lock of this machine whose boot field is no boot id, then fails naming the lock", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-lock-"))
    const file = path.join(dir, "u.gold.json")
    writeFileSync(path.join(dir, "waiter.mjs"), waiter(file))
    const machine = readFileSync("/etc/machine-id", "utf8").trim()
    writeFileSync(`${file}.lock`, JSON.stringify({ host: hostname(), pid: process.pid, holding: "no boot id", platform: "linux", boot: "", machine, ns: readlinkSync("/proc/self/ns/pid"), start: "1" }))
    const waiting = spawn(process.execPath, [path.join(dir, "waiter.mjs")], { stdio: ["ignore", "pipe", "inherit"] })
    let out = ""
    waiting.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")))
    await new Promise((resolve) => waiting.on("exit", resolve))
    const got = JSON.parse(out.trim()) as { failed: string; after: number }
    expect(got.after).toBeGreaterThanOrEqual(30_000)
    expect(got.failed).toContain(`delete ${file}.lock`)
    expect(existsSync(`${file}.lock`)).toBe(true)
  }, 60_000)
})
