import { execFileSync, spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"

const win = process.platform === "win32"
const repo = path.join(import.meta.dirname, "..")
const src = (name) => JSON.stringify(pathToFileURL(path.join(repo, "src", name)).href)
const bin = path.join(repo, "bin", "skiair.js")
const exampleDir = path.join(repo, "examples", "shapes")
const rounds = Number(process.env.VERIFY_ROUNDS ?? "20")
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

const project = (files = {}, from = exampleDir, base = tmpdir()) => {
  const dir = mkdtempSync(path.join(base, "skv-"))
  if (from !== undefined) cpSync(from, dir, { recursive: true, filter: (file) => !["skiair", ".skiair", "node_modules"].includes(path.basename(file)) || path.dirname(file) !== from })
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), text)
  }
  git(dir, "init", "-q", "-b", "main")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}

const proc = (args, cwd, env = {}) => {
  const child = spawn(args[0], args.slice(1), { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] })
  let out = ""
  let err = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  child.stderr.on("data", (chunk) => (err += chunk))
  const done = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal, out: out.trimEnd(), err: err.trimEnd() })))
  const exited = new Promise((resolve) => child.on("exit", resolve))
  return { child, done, exited }
}

const cli = (cwd, ...args) => proc([process.execPath, bin, ...args], cwd).done

const script = (dir, name, text) => {
  const file = path.join(dir, name)
  writeFileSync(file, text)
  return file
}

const stack = (text) => /\n\s+at /.test(text)

const kill = (pid, how) => {
  if (how === "taskkill") execFileSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "ignore" })
  else process.kill(pid, "SIGKILL")
}

const holderPrelude = `import fs from "node:fs"
import path from "node:path"
import { syncBuiltinESMExports } from "node:module"
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const mark = (dir, name, value = "") => fs.writeFileSync(path.join(dir, name), String(value))
`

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
export default { adapter, heldShare: 0, judges: [judge("cheap", "acme"), judge("gate", "globex")] }
`

const label = (dir, unit, text) => {
  const file = path.join(dir, "units", `${unit}.json`)
  writeFileSync(file, readFileSync(file, "utf8").replace(/"label": "[^"]*"/, `"label": "${text}"`))
}

const goldOf = (dir, unit = "button") => JSON.parse(readFileSync(path.join(dir, "skiair", "shapes", `${unit}.gold.json`), "utf8"))

const strays = (folder) => readdirSync(folder).filter((name) => name.endsWith(".tmp") || name.includes(".lock"))

describe("lock: mutual exclusion under contention", () => {
  it("12 processes add one entry each per round, a concurrent reader never sees half a file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skv-ex-"))
    const gold = path.join(dir, "u.gold.json")
    writeFileSync(gold, "[]")
    const contenders = 12
    const each = Number(process.env.VERIFY_EX_ROUNDS ?? "40")
    const contender = script(
      dir,
      "contender.mjs",
      `${holderPrelude}
const { lockGold } = await import(${src("lock.ts")})
const { replace, readText } = await import(${src("files.ts")})
const [dir, id, rounds] = process.argv.slice(2)
const gold = path.join(dir, "u.gold.json")
while (!fs.existsSync(path.join(dir, "go"))) sleep(2)
const pad = "x".repeat(400)
for (let round = 0; round < Number(rounds); round++) {
  lockGold(gold, () => {
    fs.appendFileSync(path.join(dir, "log"), "enter " + id + "\\n")
    const list = JSON.parse(readText(gold))
    const count = Number(fs.readFileSync(path.join(dir, "count"), "utf8"))
    sleep(1)
    list.push({ id: id + "-" + round, pad })
    replace(gold, JSON.stringify(list, null, 2))
    fs.writeFileSync(path.join(dir, "count"), String(count + 1))
    fs.appendFileSync(path.join(dir, "log"), "leave " + id + "\\n")
  })
}
`,
    )
    const reader = script(
      dir,
      "reader.mjs",
      `${holderPrelude}
const [dir, id] = process.argv.slice(2)
const gold = path.join(dir, "u.gold.json")
const seen = { ok: 0, torn: [], codes: {} }
while (!fs.existsSync(path.join(dir, "stop"))) {
  try {
    const text = fs.readFileSync(gold, "utf8")
    try { JSON.parse(text); seen.ok++ } catch { seen.torn.push(text.length) }
  } catch (error) { seen.codes[error.code] = (seen.codes[error.code] ?? 0) + 1 }
}
fs.writeFileSync(path.join(dir, "reader-" + id + ".json"), JSON.stringify(seen))
`,
    )
    writeFileSync(path.join(dir, "count"), "0")
    const readers = [0, 1].map((id) => proc([process.execPath, reader, dir, String(id)], dir))
    const running = Array.from({ length: contenders }, (_, id) => proc([process.execPath, contender, dir, String(id), String(each)], dir))
    await pause(1500)
    const started = Date.now()
    writeFileSync(path.join(dir, "go"), "")
    const results = await Promise.all(running.map((one) => one.done))
    const seconds = (Date.now() - started) / 1000
    writeFileSync(path.join(dir, "stop"), "")
    await Promise.all(readers.map((one) => one.done))
    const readersSeen = [0, 1].map((id) => JSON.parse(readFileSync(path.join(dir, `reader-${String(id)}.json`), "utf8")))
    const list = JSON.parse(readFileSync(gold, "utf8"))
    const log = readFileSync(path.join(dir, "log"), "utf8").split("\n").filter(Boolean)
    const overlaps = log.filter((line, index) => (index % 2 === 0 ? !line.startsWith("enter ") : line !== log[index - 1]?.replace("enter", "leave")))
    seen("exclusion", { contenders, each, seconds, entries: list.length, count: readFileSync(path.join(dir, "count"), "utf8"), overlaps: overlaps.length, readers: readersSeen.map((r) => ({ ok: r.ok, torn: r.torn.length, codes: r.codes })), strays: strays(dir) })
    expect(results.filter((r) => r.code !== 0).map((r) => r.err.slice(0, 400))).toEqual([])
    expect(overlaps).toEqual([])
    expect(new Set(list.map((e) => e.id)).size).toBe(contenders * each)
    expect(Number(readFileSync(path.join(dir, "count"), "utf8"))).toBe(contenders * each)
    expect(readersSeen.flatMap((r) => r.torn)).toEqual([])
    expect(strays(dir)).toEqual([])
  }, 600_000)
})

const holderScript = `${holderPrelude}
const [dir, point] = process.argv.slice(2)
const gold = path.join(dir, "u.gold.json")
const real = { rename: fs.renameSync, unlink: fs.unlinkSync, rm: fs.rmSync }
const stop = (name) => { mark(dir, "at-" + name, process.pid); sleep(600000) }
if (point === "temp") fs.renameSync = (from, to) => { if (String(from).endsWith(".tmp")) stop("temp"); return real.rename(from, to) }
if (point === "dropping") {
  fs.unlinkSync = (file) => { if (String(file).endsWith(".lock")) stop("dropping"); return real.unlink(file) }
  fs.rmSync = (file, options) => { if (String(file).endsWith(".lock")) stop("dropping"); return real.rm(file, options) }
}
syncBuiltinESMExports()
const { lockGold } = await import(${src("lock.ts")})
const { replace, readText } = await import(${src("files.ts")})
lockGold(gold, () => {
  if (point === "taken") stop("taken")
  const before = JSON.parse(readText(gold))
  if (point === "read") stop("read")
  replace(gold, JSON.stringify({ v: "holder", was: before.v, pad: "h".repeat(200000) }))
  if (point === "renamed") stop("renamed")
})
`

const waiterScript = `${holderPrelude}
const [dir] = process.argv.slice(2)
const gold = path.join(dir, "u.gold.json")
const { lockGold } = await import(${src("lock.ts")})
const { replace, readText } = await import(${src("files.ts")})
mark(dir, "waiting")
const result = {}
try {
  lockGold(gold, () => {
    result.entered = Date.now()
    const text = readText(gold)
    try { result.saw = JSON.parse(text).v } catch { result.saw = "TORN " + text.length }
    replace(gold, JSON.stringify({ v: "waiter" }))
  })
} catch (error) { result.error = String(error.message) }
mark(dir, "waiter.json", JSON.stringify(result))
`

describe("lock: a holder killed at each point of read-merge-write", () => {
  const points = ["taken", "read", "temp", "renamed", "dropping"]
  const ways = win ? ["process.kill", "taskkill"] : ["process.kill"]
  for (const how of ways)
    for (const point of points)
      it(`${point}, killed by ${how}: the waiter proceeds at once and sees a whole file`, async () => {
        const dir = mkdtempSync(path.join(tmpdir(), "skv-kill-"))
        const gold = path.join(dir, "u.gold.json")
        writeFileSync(gold, JSON.stringify({ v: "old", pad: "o".repeat(200000) }))
        const holder = proc([process.execPath, script(dir, "holder.mjs", holderScript), dir, point], dir)
        await until(() => existsSync(path.join(dir, `at-${point}`)), 20_000, `holder reaches ${point}`)
        const waiter = proc([process.execPath, script(dir, "waiter.mjs", waiterScript), dir], dir)
        await until(() => existsSync(path.join(dir, "waiting")), 20_000, "waiter starts")
        await pause(400)
        const early = existsSync(path.join(dir, "waiter.json")) ? JSON.parse(readFileSync(path.join(dir, "waiter.json"), "utf8")) : undefined
        const killedAt = Date.now()
        kill(holder.child.pid, how)
        await holder.done
        const w = await waiter.done
        const result = JSON.parse(readFileSync(path.join(dir, "waiter.json"), "utf8"))
        const after = JSON.parse(readFileSync(gold, "utf8"))
        const left = strays(dir)
        seen("kill", { how, point, early: early !== undefined, wait: result.entered - killedAt, saw: result.saw, error: result.error, final: after.v, left, waiterErr: w.err.slice(0, 300) })
        expect(result.error).toBeUndefined()
        expect(["old", "holder"]).toContain(result.saw)
        if (point === "dropping") expect(result.saw).toBe("holder")
        if (point !== "dropping") expect(early, "the waiter entered while the holder was alive").toBeUndefined()
        if (point !== "dropping") expect(result.entered - killedAt).toBeLessThan(2000)
        expect(after.v).toBe("waiter")
      }, 120_000)
})

describe("lock: a live holder slower than the wait", () => {
  it("waiters fail after 30 s with one line or one JSON document and exit 1; the holder's write survives", async () => {
    const dir = project()
    expect((await cli(dir, "accept", "--all", "--by", "start")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    label(dir, "button", "Slow holder")
    const gold = path.join(dir, "skiair", "shapes", "button.gold.json")
    const holder = proc(
      [
        process.execPath,
        script(
          dir,
          "slow.mjs",
          `${holderPrelude}
const { lockGold } = await import(${src("lock.ts")})
const { replace, readText } = await import(${src("files.ts")})
const gold = ${JSON.stringify(gold)}
lockGold(gold, () => {
  mark(${JSON.stringify(dir)}, "held")
  sleep(40000)
  const g = JSON.parse(readText(gold))
  g.looks.light.by = "holder"
  replace(gold, JSON.stringify(g, null, 2) + "\\n")
})
mark(${JSON.stringify(dir)}, "released", Date.now())
`,
        ),
      ],
      dir,
    )
    await until(() => existsSync(path.join(dir, "held")), 20_000, "holder holds")
    const started = Date.now()
    const [plain, json] = await Promise.all([cli(dir, "accept", "shapes/button", "--by", "w1"), cli(dir, "accept", "shapes/button", "--by", "w2", "--json")])
    const waited = (Date.now() - started) / 1000
    const h = await holder.done
    const parsed = (() => {
      try {
        return JSON.parse(json.out)
      } catch {
        return "NOT ONE JSON DOCUMENT"
      }
    })()
    seen("slow", { waited, plain, json: { code: json.code, out: parsed, errLines: json.err.split("\n").length }, holder: h.code, gold: goldOf(dir).looks.light.by, strays: strays(path.dirname(gold)) })
    expect(h.code).toBe(0)
    expect(waited).toBeGreaterThan(29)
    expect(plain.code).toBe(1)
    expect(json.code).toBe(1)
    expect(plain.out + plain.err).toMatch(/has been held by .* for 30 s/)
    expect(plain.out + plain.err).not.toMatch(/^accepted/m)
    expect(stack(plain.err) || stack(json.err)).toBe(false)
    expect(typeof parsed).toBe("object")
    expect(goldOf(dir).looks.light.by).toBe("holder")
    expect(strays(path.dirname(gold))).toEqual([])
  }, 180_000)
})

const holdFor = (dir, file, seconds) =>
  proc(
    [
      process.execPath,
      script(
        dir,
        `hold-${String(Date.now())}.mjs`,
        `${holderPrelude}
const { lockGold } = await import(${src("lock.ts")})
lockGold(${JSON.stringify(file)}, () => { mark(${JSON.stringify(dir)}, "held-now"); sleep(${String(seconds * 1000)}) })
`,
      ),
    ],
    dir,
  )

describe("lock: other opens while it is held", () => {
  it("check, show and eval read gold and answers while another process holds the lock", async () => {
    const dir = project({ "skiair.config.mjs": judged, ".gitignore": ".skiair\nout\n" })
    expect((await cli(dir, "accept", "shapes/button", "--by", "start")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    const gold = path.join(dir, "skiair", "shapes", "button.gold.json")
    rmSync(path.join(dir, "held-now"), { force: true })
    const holder = holdFor(dir, gold, 12)
    await until(() => existsSync(path.join(dir, "held-now")), 20_000, "holder holds")
    const t0 = Date.now()
    const check = await cli(dir, "check", "shapes/button")
    const t1 = Date.now()
    const show = await cli(dir, "show", "shapes/button", "--out", path.join(dir, "out"))
    const t2 = Date.now()
    label(dir, "button", "Eval while held")
    const evaluated = await cli(dir, "eval", "shapes/button")
    const t3 = Date.now()
    await holder.done
    seen("readers", { check: { code: check.code, s: (t1 - t0) / 1000, out: check.out.slice(0, 120) }, show: { code: show.code, s: (t2 - t1) / 1000, err: show.err.slice(0, 200) }, eval: { code: evaluated.code, s: (t3 - t2) / 1000, err: evaluated.err.slice(0, 300) } })
    expect(check.code).toBe(0)
    expect((t1 - t0) / 1000).toBeLessThan(8)
    expect(show.code).toBe(0)
    expect(stack(evaluated.err)).toBe(false)
    expect(evaluated.code).toBeLessThan(2)
  }, 180_000)

  it("children started inside the lock do not keep it after the holder is killed", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skv-inherit-"))
    const gold = path.join(dir, "u.gold.json")
    writeFileSync(gold, "{}")
    const kid = script(dir, "kid.mjs", `setTimeout(() => {}, 90000)\nprocess.on("disconnect", () => {})\n`)
    const holder = proc(
      [
        process.execPath,
        script(
          dir,
          "holder.mjs",
          `${holderPrelude}
import { spawn, fork } from "node:child_process"
const { lockGold } = await import(${src("lock.ts")})
lockGold(${JSON.stringify(gold)}, () => {
  const kids = [
    spawn(process.execPath, [${JSON.stringify(kid)}], { detached: true, stdio: "ignore" }),
    fork(${JSON.stringify(kid)}, [], { detached: true, stdio: ["ignore", "inherit", "inherit", "ipc"], serialization: "advanced" }),
    spawn(process.execPath, [${JSON.stringify(kid)}], { stdio: "inherit" }),
  ]
  mark(${JSON.stringify(dir)}, "kids", JSON.stringify(kids.map((k) => k.pid)))
  sleep(600000)
})
`,
        ),
      ],
      dir,
    )
    await until(() => existsSync(path.join(dir, "kids")), 20_000, "children started")
    const kids = JSON.parse(readFileSync(path.join(dir, "kids"), "utf8"))
    await pause(500)
    const killedAt = Date.now()
    kill(holder.child.pid, win ? "taskkill" : "process.kill")
    await holder.exited
    const waiter = await proc([process.execPath, script(dir, "waiter.mjs", waiterScript), dir], dir).done
    const result = JSON.parse(readFileSync(path.join(dir, "waiter.json"), "utf8"))
    const alive = kids.filter((pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    })
    for (const pid of alive) process.kill(pid, "SIGKILL")
    seen("inherit", { wait: result.entered - killedAt, error: result.error, kidsAliveAfterHolderDied: alive.length, waiterErr: waiter.err.slice(0, 200) })
    expect(result.error).toBeUndefined()
    expect(result.entered - killedAt).toBeLessThan(3000)
  }, 120_000)

  it("a worker thread that held the lock and was terminated frees it when its process ends", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skv-worker-"))
    const gold = path.join(dir, "u.gold.json")
    writeFileSync(gold, "{}")
    const main = await proc(
      [
        process.execPath,
        script(
          dir,
          "main.mjs",
          `${holderPrelude}
import { Worker } from "node:worker_threads"
const { lockGold } = await import(${src("lock.ts")})
const worker = new Worker(\`
const { lockGold } = await import(${src("lock.ts").replaceAll("`", "")})
const { parentPort } = await import("node:worker_threads")
lockGold(${JSON.stringify(gold).replaceAll("\\", "\\\\")}, () => { parentPort.postMessage("held"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600000) })
\`, { eval: true, type: "module" })
await new Promise((resolve) => worker.once("message", resolve))
await worker.terminate()
const t = Date.now()
let outcome
try { lockGold(${JSON.stringify(gold)}, () => {}); outcome = "taken" } catch (error) { outcome = error.message.slice(0, 160) }
mark(${JSON.stringify(dir)}, "main.json", JSON.stringify({ outcome, s: (Date.now() - t) / 1000 }))
`,
        ),
      ],
      dir,
    ).done
    const t = Date.now()
    const waiter = await proc([process.execPath, script(dir, "waiter.mjs", waiterScript), dir], dir).done
    const result = JSON.parse(readFileSync(path.join(dir, "waiter.json"), "utf8"))
    const inMain = existsSync(path.join(dir, "main.json")) ? JSON.parse(readFileSync(path.join(dir, "main.json"), "utf8")) : main.err.slice(0, 300)
    seen("worker", { sameProcessAfterTerminate: inMain, nextProcessWait: result.entered - t, error: result.error, waiterErr: waiter.err.slice(0, 200) })
    expect(result.error).toBeUndefined()
    expect(result.entered - t).toBeLessThan(3000)
  }, 120_000)

  it("git status, add and checkout while the lock is held", async () => {
    const dir = project()
    expect((await cli(dir, "accept", "--all", "--by", "start")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    const gold = path.join(dir, "skiair", "shapes", "button.gold.json")
    rmSync(path.join(dir, "held-now"), { force: true })
    const holder = holdFor(dir, gold, 10)
    await until(() => existsSync(path.join(dir, "held-now")), 20_000, "holder holds")
    const status = await proc(["git", "status", "--porcelain"], dir).done
    writeFileSync(gold, readFileSync(gold, "utf8").replace('"by": "start"', '"by": "edited"'))
    const checkout = await proc(["git", "checkout", "--", "skiair/shapes/button.gold.json"], dir).done
    const add = await proc(["git", "add", "-A"], dir).done
    const staged = git(dir, "diff", "--cached", "--name-only")
    const h = await holder.done
    seen("git", { status, checkout: { code: checkout.code, err: checkout.err }, add: { code: add.code, err: add.err.slice(0, 300) }, staged, holder: h.code, lockLeft: strays(path.dirname(gold)) })
    expect(checkout.code).toBe(0)
    expect(h.code).toBe(0)
  }, 120_000)
})

describe.skipIf(!win)("lock: the self-check on first lock", () => {
  it("refuses to run when a second open is not refused, in one line or one JSON document, and leaves gold alone", async () => {
    const dir = project()
    expect((await cli(dir, "accept", "--all", "--by", "start")).code).toBe(0)
    label(dir, "button", "Self check")
    const before = readFileSync(path.join(dir, "skiair", "shapes", "button.gold.json"), "utf8")
    const decoy = script(dir, "decoy.txt", "decoy")
    const fake = script(
      dir,
      "fake.mjs",
      `import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
const real = fs.openSync
fs.openSync = (file, flags, ...rest) => (flags === "r" && String(file).endsWith(".lock") ? real(${JSON.stringify(decoy)}, "r") : real(file, flags, ...rest))
syncBuiltinESMExports()
const { runCli } = await import(${src("index.ts")})
process.exitCode = await runCli(process.argv.slice(2), { out: (l) => console.log(l), err: (l) => console.error(l) })
`,
    )
    const plain = await proc([process.execPath, fake, "accept", "shapes/button", "--by", "x"], dir).done
    const json = await proc([process.execPath, fake, "accept", "shapes/button", "--by", "x", "--json"], dir).done
    const after = readFileSync(path.join(dir, "skiair", "shapes", "button.gold.json"), "utf8")
    seen("selfcheck", { plain, json: { code: json.code, out: json.out.slice(0, 400), errLines: json.err.split("\n").length }, goldUnchanged: after === before, left: strays(path.join(dir, "skiair", "shapes")) })
    expect(plain.code).toBe(1)
    expect(plain.out + plain.err).toContain("could be opened a second time")
    expect(stack(plain.err)).toBe(false)
    expect(plain.out).not.toMatch(/^accepted/m)
    expect(after).toBe(before)
    expect(() => JSON.parse(json.out)).not.toThrow()
  }, 120_000)
})

const psHold = (file, seconds, share) => {
  const held = proc(
    [
      "powershell",
      "-NoProfile",
      "-Command",
      `$f = [System.IO.File]::Open('${file.replaceAll("'", "''")}', 'Open', 'Read', '${share}'); Write-Output 'open'; Start-Sleep -Seconds ${String(seconds)}; $f.Close()`,
    ],
    path.dirname(file),
  )
  let open = false
  held.child.stdout.on("data", (chunk) => {
    if (String(chunk).includes("open")) open = true
  })
  return { ...held, open: () => open }
}

describe.skipIf(!win)("rename over a gold file another program holds open", () => {
  const setup = async () => {
    const dir = project()
    expect((await cli(dir, "accept", "--all", "--by", "start")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    return { dir, gold: path.join(dir, "skiair", "shapes", "button.gold.json") }
  }

  it("a reader without delete sharing for 3 s: accept waits and writes", async () => {
    const { dir, gold } = await setup()
    label(dir, "button", "Held three")
    const held = psHold(gold, 3, "Read")
    await until(held.open, 30_000, "powershell opened the gold")
    const t = Date.now()
    const accepted = await cli(dir, "accept", "shapes/button", "--by", "after3")
    const s = (Date.now() - t) / 1000
    await held.done
    seen("rename3", { s, code: accepted.code, out: accepted.out, err: accepted.err.slice(0, 300), by: goldOf(dir).looks.light.by, left: strays(path.dirname(gold)) })
    expect(accepted.code).toBe(0)
    expect(goldOf(dir).looks.light.by).toBe("after3")
    expect(strays(path.dirname(gold))).toEqual([])
  }, 120_000)

  for (const share of ["Read", "None"])
    it(`a reader with share ${share} for 25 s: accept fails the unit loudly, prints no "accepted", keeps the file and its temp clean`, async () => {
      const { dir, gold } = await setup()
      label(dir, "button", `Held ${share}`)
      const before = readFileSync(gold, "utf8")
      const held = psHold(gold, 25, share)
      await until(held.open, 30_000, "powershell opened the gold")
      const t = Date.now()
      const [plain, json] = await Promise.all([cli(dir, "accept", "shapes/button", "--by", "blocked"), cli(dir, "accept", "shapes/chip", "shapes/button", "--by", "blocked2", "--json")])
      const s = (Date.now() - t) / 1000
      await held.done
      const after = readFileSync(gold, "utf8")
      let parsed
      try {
        parsed = JSON.parse(json.out)
      } catch {
        parsed = `NOT JSON: ${json.out.slice(0, 200)}`
      }
      seen(`rename25-${share}`, { s, plain, json: { code: json.code, out: parsed, err: json.err.slice(0, 300) }, unchanged: after === before, left: strays(path.dirname(gold)) })
      expect(plain.code).not.toBe(0)
      expect(plain.out).not.toMatch(/^accepted\s+shapes\/button/m)
      expect(plain.out + plain.err).toContain("button.gold.json")
      expect(stack(plain.err) || stack(json.err)).toBe(false)
      expect(after).toBe(before)
      expect(strays(path.dirname(gold))).toEqual([])
      expect(typeof parsed).toBe("object")
      expect(JSON.stringify(parsed.accepted ?? [])).not.toContain("shapes/button")
    }, 120_000)
})

const many = async (count) => {
  const files = {}
  const button = readFileSync(path.join(exampleDir, "units", "button.json"), "utf8")
  for (let i = 0; i < count; i++) files[`units/u${String(i)}.json`] = button
  const dir = project({ ...files, "skiair.config.mjs": judged, ".gitignore": ".skiair\n" })
  for (const name of ["badge", "button", "chip"]) rmSync(path.join(dir, "units", `${name}.json`))
  rmSync(path.join(dir, "cards"), { recursive: true, force: true })
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "units")
  return dir
}

const twenty = async (count) => {
  const dir = await many(count)
  const ids = Array.from({ length: count }, (_, i) => `shapes/u${String(i)}`)
  expect((await cli(dir, "accept", ...ids, "--by", "start")).code).toBe(0)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "gold")
  const bad = []
  const t = Date.now()
  for (let round = 1; round <= rounds; round++) {
    for (let i = 0; i < count; i++) label(dir, `u${String(i)}`, `R${String(round)} n${String(i)}`)
    const runs = await Promise.all([
      cli(dir, "accept", ...ids, "--look", "light", "--by", "agentA", "--jobs", "1"),
      cli(dir, "accept", ...ids, "--look", "dark", "--by", "agentB", "--jobs", "1"),
      cli(dir, "eval", ...ids, "--jobs", "1"),
      cli(dir, "compare", ...ids, "--seed", String(round), "--jobs", "1"),
      cli(dir, "check", ...ids, "--jobs", "1"),
    ])
    const problems = runs.flatMap((r, i) => [...(r.code > 1 || r.code === null ? [`run ${String(i)} exit ${String(r.code)}`] : []), ...(stack(r.err) ? [`run ${String(i)} stack: ${r.err.slice(0, 300)}`] : [])])
    if (runs[0].code !== 0 || runs[1].code !== 0) problems.push(`accept exits ${String(runs[0].code)} ${String(runs[1].code)}: ${runs[0].err.slice(0, 200)} ${runs[1].err.slice(0, 200)}`)
    for (let i = 0; i < count; i++) {
      const gold = goldOf(dir, `u${String(i)}`)
      if (gold.looks.light?.by !== "agentA" || gold.looks.dark?.by !== "agentB") problems.push(`u${String(i)} by ${String(gold.looks.light?.by)} ${String(gold.looks.dark?.by)}`)
    }
    const after = await cli(dir, "check", ...ids)
    if (after.out !== `${String(count * 2)} drawings in ${String(count)} units: all same as gold`) problems.push(`check: ${after.out.slice(0, 200)}`)
    const folder = path.join(dir, "skiair", "shapes")
    const extra = readdirSync(folder).filter((name) => !name.endsWith(".json"))
    if (extra.length > 0) problems.push(`extra files ${extra.join(" ")}`)
    for (const name of readdirSync(folder).filter((n) => n.endsWith(".json"))) {
      try {
        JSON.parse(readFileSync(path.join(folder, name), "utf8"))
      } catch {
        problems.push(`${name} not whole`)
      }
    }
    const trees = git(dir, "worktree", "list").trim().split("\n")
    if (trees.length !== 1) problems.push(`worktrees ${trees.join(" | ")}`)
    if (problems.length > 0) bad.push({ round, problems })
  }
  seen(`twenty-${String(count)}`, { rounds, seconds: (Date.now() - t) / 1000, bad })
  expect(bad).toEqual([])
}

describe("twenty concurrent rounds of accept, accept, eval, compare and check", () => {
  it("on one unit", () => twenty(1), 1_800_000)
  it("on ten units", () => twenty(10), 1_800_000)
})

const fixtureGold = path.join(import.meta.dirname, "fixtures", "linux-gold")

describe("gold across systems and line endings", () => {
  it("gold written on Linux reads as same here, checked out with LF and with CRLF, with the same digests", async () => {
    const dir = project()
    cpSync(fixtureGold, path.join(dir, "skiair"), { recursive: true })
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "linux gold")
    const crlf = mkdtempSync(path.join(tmpdir(), "skv-crlf-"))
    git(tmpdir(), "clone", "-q", "-c", "core.autocrlf=true", dir, crlf)
    const lf = mkdtempSync(path.join(tmpdir(), "skv-lf-"))
    git(tmpdir(), "clone", "-q", "-c", "core.autocrlf=false", "-c", "core.eol=lf", dir, lf)
    const crlfText = readFileSync(path.join(crlf, "skiair", "shapes", "button.gold.json"), "utf8")
    const unitText = readFileSync(path.join(crlf, "units", "button.json"), "utf8")
    const results = {}
    for (const [name, where] of [["lf", lf], ["crlf", crlf]]) {
      const plain = await cli(where, "check")
      const json = await cli(where, "check", "--json")
      results[name] = { code: plain.code, out: plain.out, digests: JSON.parse(json.out).results.map((r) => `${r.unit} ${r.look} ${r.digest} ${r.status}`) }
    }
    const beforeAccept = readFileSync(path.join(crlf, "skiair", "shapes", "button.gold.json"), "utf8")
    const accepted = await cli(crlf, "accept", "--all")
    const rewritten = readFileSync(path.join(crlf, "skiair", "shapes", "button.gold.json"), "utf8") !== beforeAccept
    seen("crlf", { goldHasCRLF: crlfText.includes("\r\n"), unitHasCRLF: unitText.includes("\r\n"), lf: results.lf.out, crlf: results.crlf.out, sameDigests: JSON.stringify(results.lf.digests) === JSON.stringify(results.crlf.digests), acceptCode: accepted.code, acceptOut: accepted.out, rewritten })
    if (win) expect(crlfText.includes("\r\n")).toBe(true)
    expect(results.lf.code).toBe(0)
    expect(results.crlf.code).toBe(0)
    expect(results.crlf.digests).toEqual(results.lf.digests)
    expect(rewritten).toBe(false)
  }, 180_000)

  it.skipIf(process.env.VERIFY_WRITE_GOLD === undefined)("writes gold here for the other system", async () => {
    const dir = project()
    expect((await cli(dir, "accept", "--all", "--by", process.platform)).code).toBe(0)
    cpSync(path.join(dir, "skiair"), process.env.VERIFY_WRITE_GOLD, { recursive: true })
  })

  it.skipIf(process.env.VERIFY_FOREIGN_GOLD === undefined)("reads gold written on the other system as same", async () => {
    const dir = project()
    cpSync(process.env.VERIFY_FOREIGN_GOLD, path.join(dir, "skiair"), { recursive: true })
    const by = goldOf(dir).looks.light.by
    const checked = await cli(dir, "check")
    seen("foreign", { by, code: checked.code, out: checked.out })
    expect(by).not.toBe(process.platform)
    expect(checked).toMatchObject({ code: 0 })
    expect(checked.out).toContain("all same as gold")
  }, 120_000)
})

describe("paths with spaces, non-ASCII characters and a long path", () => {
  it("accept, check and compare work and print paths with /", async () => {
    const top = mkdtempSync(path.join(tmpdir(), "skv path ü 日本 "))
    let deep = path.join(top, "a folder with spaces", "ünïcödé 名前")
    while (deep.length < 190) deep = path.join(deep, "deeper folder name")
    mkdirSync(deep, { recursive: true })
    const dir = project({ "skiair.config.mjs": judged, ".gitignore": ".skiair\n" }, exampleDir, deep)
    git(dir, "config", "core.longpaths", "true")
    const accepted = await cli(dir, "accept", "--all", "--by", "path")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    label(dir, "button", "Path change")
    const checked = await cli(dir, "check", "--json")
    const compared = await cli(dir, "compare", "shapes/button", "--json")
    const sub = path.join(dir, "units")
    const fromSub = await cli(sub, "check", "shapes/chip")
    const longest = Math.max(...readdirSync(path.join(dir, "skiair", "shapes")).map((name) => path.join(dir, "skiair", "shapes", name).length))
    let compareJson
    try {
      compareJson = JSON.parse(compared.out)
    } catch {
      compareJson = compared.out.slice(0, 300)
    }
    seen("paths", { root: dir.length, longest, accept: accepted.code, acceptOut: accepted.out.slice(0, 200), acceptErr: accepted.err.slice(0, 300), check: checked.code, compare: compared.code, compareErr: compared.err.slice(0, 400), compareJson: JSON.stringify(compareJson).slice(0, 600), fromSub, backslash: /\\/.test(checked.out + compared.out + accepted.out) })
    expect(accepted.code).toBe(0)
    expect(checked.code).toBe(1)
    expect(stack(compared.err)).toBe(false)
    expect(compared.code).toBeLessThan(2)
    expect(/\\/.test(checked.out + accepted.out)).toBe(false)
    expect(git(dir, "worktree", "list").trim().split("\n")).toHaveLength(1)
  }, 300_000)
})

const scratchesOf = (dir) =>
  git(dir, "worktree", "list", "--porcelain")
    .split("\n\n")
    .filter((block) => block.includes("skiair-base-"))

describe("compare's scratch checkout", () => {
  const slowConfig = `${judged.replace("export default { adapter,", "const base = { adapter,")}
const slow = { ...adapter, draw: (unit, look) => { if (process.cwd().includes("skiair-base-")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000); return adapter.draw(unit, look) } }
export default { ...base, adapter: slow }
`
  const setup = async () => {
    const dir = project({ "skiair.config.mjs": slowConfig, ".gitignore": ".skiair\n" })
    expect((await cli(dir, "accept", "--all", "--by", "start")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    label(dir, "button", "Scratch")
    rmSync(path.join(dir, ".skiair"), { recursive: true, force: true })
    return dir
  }

  it("is gone after a normal end, after compare and its child are both killed (next run), and a prunable record is cleared", async () => {
    const dir = await setup()
    const fresh = () => rmSync(path.join(dir, ".skiair"), { recursive: true, force: true })
    const normal = await cli(dir, "compare", "shapes/button")
    fresh()
    const afterNormal = scratchesOf(dir)
    const started = proc([process.execPath, bin, "compare", "shapes/button"], dir)
    await until(() => scratchesOf(dir).length === 1, 60_000, "a scratch checkout exists")
    const folder = scratchesOf(dir)[0].split("\n")[0].replace(/^worktree /, "")
    if (win) execFileSync("taskkill", ["/F", "/T", "/PID", String(started.child.pid)], { stdio: "ignore" })
    else started.child.kill("SIGKILL")
    await started.done
    const children = win ? execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8" }) : ""
    await pause(1500)
    const leftAfterTreeKill = existsSync(folder)
    fresh()
    const next = await cli(dir, "compare", "shapes/button")
    const afterNext = { folder: existsSync(folder), records: scratchesOf(dir).length }
    const hostHash = (await import("node:crypto")).createHash("sha256").update((await import("node:os")).hostname()).digest("hex").slice(0, 8)
    const fake = path.join(tmpdir(), `skiair-base-${hostHash}-999999-prunable`)
    const mine = mkdtempSync(path.join(tmpdir(), "skv-user-tree-"))
    rmSync(mine, { recursive: true })
    git(dir, "worktree", "add", "--detach", "--quiet", mine, "HEAD")
    rmSync(mine, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    git(dir, "worktree", "add", "--detach", "--quiet", fake, "HEAD")
    rmSync(fake, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    fresh()
    const prunableBefore = git(dir, "worktree", "list").includes("prunable")
    const third = await cli(dir, "compare", "shapes/button")
    const listAfter = git(dir, "worktree", "list")
    const prunableAfter = listAfter.includes("skiair-base-")
    const userRecordKept = listAfter.includes(path.basename(mine))
    seen("scratch", { normal: normal.code, afterNormal: afterNormal.length, leftAfterTreeKill, afterNext, next: next.code, prunableBefore, prunableAfter, userRecordKept, third: third.code, nodesAfterKill: children.includes("base-draw") ? "base-draw child still running" : "none" })
    expect(normal.code).toBeLessThan(2)
    expect(afterNormal).toEqual([])
    expect(afterNext).toEqual({ folder: false, records: 0 })
    expect(prunableBefore).toBe(true)
    expect(prunableAfter).toBe(false)
  }, 300_000)

  it("an ordinary compare leaves the record of a user's worktree whose folder is away (an unplugged drive)", async () => {
    const dir = await setup()
    const mine = path.join(mkdtempSync(path.join(tmpdir(), "skv-drive-")), "tree")
    git(dir, "worktree", "add", "--detach", "--quiet", mine, "HEAD")
    writeFileSync(path.join(mine, "only-here.txt"), "work that exists only in this worktree\n")
    git(mine, "add", "only-here.txt")
    git(mine, "commit", "-qm", "only reachable from this worktree")
    const only = git(mine, "rev-parse", "HEAD").trim()
    const away = `${mine}-away`
    execFileSync(win ? "cmd" : "mv", win ? ["/c", "move", mine, away] : [mine, away], { stdio: "ignore" })
    const before = git(dir, "worktree", "list", "--porcelain").includes(only)
    const compared = await cli(dir, "compare", "shapes/button")
    const recordKept = git(dir, "worktree", "list", "--porcelain").includes(only)
    execFileSync(win ? "cmd" : "mv", win ? ["/c", "move", away, mine] : [away, mine], { stdio: "ignore" })
    let headBack
    try {
      headBack = git(mine, "rev-parse", "HEAD").trim()
    } catch (error) {
      headBack = String(error.message).split("\n")[0]
    }
    seen("user-worktree", { compare: compared.code, recordBefore: before, recordKept, headBack: headBack === only ? "same commit" : headBack })
    expect(before).toBe(true)
    expect(recordKept).toBe(true)
  }, 300_000)
})

describe("compare with a workspace package linked into node_modules", () => {
  it("draws the base commit's package code, not today's", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skv-ws-"))
    mkdirSync(path.join(dir, "packages", "paint"), { recursive: true })
    mkdirSync(path.join(dir, "node_modules"))
    writeFileSync(path.join(dir, "packages", "paint", "index.mjs"), "export const color = [20, 20, 20]\n")
    writeFileSync(path.join(dir, "packages", "paint", "package.json"), JSON.stringify({ name: "paint", type: "module", main: "index.mjs" }))
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }))
    writeFileSync(path.join(dir, ".gitignore"), "node_modules\n.skiair\n")
    writeFileSync(
      path.join(dir, "skiair.config.mjs"),
      `import { color } from "paint"
import { encodePng, decodePng } from ${src("png.ts")}
import { readFileSync } from "node:fs"
import path from "node:path"
const png = (c) => { const w = 30, h = 16, r = new Uint8Array(w * h * 4); for (let i = 0; i < w * h; i++) r.set([...c, 255], i * 4); return encodePng({ width: w, height: h, rgba: r }) }
const img = (dir, name) => readFileSync(path.join(dir, "images", name + ".png"))
const pristine = (bytes) => Buffer.from(encodePng(decodePng(bytes))).equals(bytes)
const red = (dir, name) => decodePng(img(dir, name)).rgba[0]
const pick = (dir, pair) => {
  const l = pristine(img(dir, pair.left)), r = pristine(img(dir, pair.right))
  if (l !== r) return l ? "right" : "left"
  return red(dir, pair.left) >= red(dir, pair.right) ? "left" : "right"
}
const judge = (id, vendor) => ({ id, vendor, run: async () => { throw new Error("unused") }, compare: async (batch) => Object.fromEntries(batch.pairs.map((pair) => [pair.pair, { pick: pick(batch.dir, pair), evidence: "pair " + pair.pair + " looked at by " + id + " with care" }])) })
export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }], draw: () => ({ data: { color }, image: async () => png(color) }) }, judges: [judge("a", "v1"), judge("b", "v2")] }
`,
    )
    symlinkSync(path.join(dir, "packages", "paint"), path.join(dir, "node_modules", "paint"), "junction")
    git(dir, "init", "-q", "-b", "main")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "base")
    const base = git(dir, "rev-parse", "HEAD").trim()
    writeFileSync(path.join(dir, "packages", "paint", "index.mjs"), "export const color = [220, 20, 20]\n")
    git(dir, "commit", "-qam", "head")
    const compared = await cli(dir, "compare", "u", "--base", base, "--seed", "3", "--json")
    let parsed
    try {
      parsed = JSON.parse(compared.out)
    } catch {
      parsed = undefined
    }
    const verdict = parsed?.looks?.[0]?.verdict
    const control = JSON.parse((await cli(dir, "compare", "u", "--base", "HEAD", "--seed", "3", "--json")).out).looks?.[0]?.verdict
    seen("junction", { code: compared.code, verdict, control, drawn: parsed?.base?.drawn, problems: parsed?.base?.problems, err: compared.err.slice(0, 400), out: parsed === undefined ? compared.out.slice(0, 400) : undefined, records: scratchesOf(dir).length })
    expect(parsed).toBeDefined()
    expect(verdict).toBeDefined()
    expect(verdict).not.toBe("same")
    expect(control).toBe("same")
    expect(scratchesOf(dir)).toEqual([])
  }, 300_000)
})

const refusals = [
  ["check", "shapes/nope"],
  ["accept"],
  ["frobnicate"],
  ["check", "--jobs", "x"],
  ["compare", "shapes/button", "--base", "no-such-ref"],
]

describe("refusals", () => {
  it("are one line on stderr, or one JSON document under --json, with the Linux exit code", async () => {
    const dir = project({ "skiair.config.mjs": judged })
    const expected = JSON.parse(process.env.VERIFY_REFUSALS ?? "null")
    const got = []
    for (const args of refusals) {
      const plain = await cli(dir, ...args)
      const json = await cli(dir, ...args, "--json")
      let parsed = true
      try {
        JSON.parse(json.out)
      } catch {
        parsed = false
      }
      got.push({ args: args.join(" "), code: plain.code, jsonCode: json.code, errLines: plain.err === "" ? 0 : plain.err.split("\n").length, out: plain.out.slice(0, 120), err: plain.err.slice(0, 200), jsonParsed: parsed, jsonErrLines: json.err === "" ? 0 : json.err.split("\n").length })
    }
    seen("refusals", got)
    for (const one of got) {
      if (one.args !== "frobnicate") expect(one.errLines, one.args).toBeLessThanOrEqual(1)
      expect(one.jsonParsed, one.args).toBe(true)
    }
    if (expected !== null) expect(got.map((one) => [one.args, one.code, one.jsonCode])).toEqual(expected)
  }, 120_000)
})
