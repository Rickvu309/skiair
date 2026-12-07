import { execFile, spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { exampleDir, git, node, project } from "./fixture.ts"
import { acceptGold } from "./gold.ts"
import type { Run } from "./fixture.ts"

const windows = process.platform === "win32"
const entry = pathToFileURL(path.join(import.meta.dirname, "index.ts")).href
const script = `import { runCli } from ${JSON.stringify(entry)}
process.exitCode = await runCli(process.argv.slice(1), { out: (line) => console.log(line), err: (line) => console.error(line) })`

const cli = (cwd: string, ...args: string[]): Promise<Run> =>
  promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, ...args], { cwd }).then(
    ({ stdout, stderr }) => ({ code: 0, out: stdout.trimEnd(), err: stderr.trimEnd() }),
    (error: { code?: number; stdout?: string; stderr?: string }) => ({ code: error.code ?? -1, out: (error.stdout ?? "").trimEnd(), err: (error.stderr ?? "").trimEnd() }),
  )

const forward = (file: string): string => file.replaceAll("\\", "/")

const looksConfig = (store: string, extra = "", top = ""): string => `import { readFileSync } from "node:fs"
const looks = Array.from({ length: 12 }, (_, i) => ({ id: "l" + i }))
export default { ${top} adapter: { units: () => [{ id: "u" }], looks: () => looks, draw: (u, l) => ({ data: readFileSync(${JSON.stringify(forward(store))} + "/" + l.id + ".txt", "utf8") })${extra} } }
`

type Side = { readonly cwd: string; readonly args: readonly string[] }

const twelveAtOnce = async (store: string, sides: readonly [Side, Side], rounds: number): Promise<{ round: number; said: number; same: number }[]> => {
  for (let i = 0; i < 12; i++) writeFileSync(path.join(store, `l${String(i)}.txt`), "0")
  const first = await cli(sides[0].cwd, "accept", "--all", ...sides[0].args)
  expect(first.code, first.out + first.err).toBe(0)
  const lost: { round: number; said: number; same: number }[] = []
  for (let round = 1; round <= rounds; round++) {
    for (let i = 0; i < 12; i++) writeFileSync(path.join(store, `l${String(i)}.txt`), `r${String(round)}`)
    const outs = await Promise.all(
      Array.from({ length: 12 }, (_, i) => {
        const side = sides[i % 2] as Side
        return cli(side.cwd, "accept", "u", "--look", `l${String(i)}`, "--jobs", "1", ...side.args)
      }),
    )
    const said = outs.filter((out) => /^accepted/m.test(out.out)).length
    const checked = JSON.parse((await cli(sides[0].cwd, "check", "u", "--jobs", "1", "--json", ...sides[0].args)).out) as { results: { status: string }[] }
    const same = checked.results.filter((result) => result.status === "same").length
    if (said !== 12 || same !== 12) lost.push({ round, said, same })
  }
  return lost
}

describe("one gold file reached by two routes", () => {
  it("loses no accepted look when a gold folder is linked between two checkouts and twelve accept at once", async () => {
    const top = mkdtempSync(path.join(tmpdir(), "skiair-linked-"))
    const store = path.join(top, "store")
    mkdirSync(path.join(store, "gold"), { recursive: true })
    const sides: Side[] = []
    for (const name of ["one", "two"]) {
      const dir = path.join(top, name)
      mkdirSync(dir)
      git(dir, "init", "-q")
      symlinkSync(path.join(store, "gold"), path.join(dir, "skiair"), windows ? "junction" : "dir")
      writeFileSync(path.join(dir, "skiair.config.mjs"), looksConfig(store))
      sides.push({ cwd: dir, args: [] })
    }
    expect(await twelveAtOnce(store, sides as [Side, Side], 10)).toEqual([])
    expect(readdirSync(path.join(store, "gold")).filter((name) => !name.endsWith(".json"))).toEqual([])
  }, 600_000)

  it("loses no accepted look when one gold file is reached from two roots", async () => {
    const top = mkdtempSync(path.join(tmpdir(), "skiair-roots-"))
    const store = path.join(top, "store")
    const outer = path.join(top, "outer")
    const pkg = path.join(outer, "pkg")
    mkdirSync(store, { recursive: true })
    mkdirSync(pkg, { recursive: true })
    git(outer, "init", "-q")
    const gold = forward(path.join(pkg, "skiair"))
    const config = path.join(pkg, "skiair.config.mjs")
    writeFileSync(config, looksConfig(store, `, goldPath: (u) => ${JSON.stringify(gold)} + "/" + u.id + ".gold.json"`, 'gold: ["**/*.gold.json"],'))
    const lost = await twelveAtOnce(store, [{ cwd: pkg, args: ["--config", config] }, { cwd: pkg, args: ["--config", config, "--root", outer] }], 10)
    expect(lost).toEqual([])
  }, 600_000)
})

const label = (dir: string, text: string): void => {
  const file = path.join(dir, "units", "button.json")
  writeFileSync(file, readFileSync(file, "utf8").replace(/"label": "[^"]*"/, `"label": "${text}"`))
}

describe("the gold's judge round", () => {
  it("never goes back when an accept that read an older round writes after one that read a newer", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "skiair-round-"))
    const file = path.join(dir, "u.gold.json")
    const verdict = (data: string) => [{ look: { id: "a" }, data: `sha256:${data.repeat(64)}` as const }]
    expect(acceptGold(file, "u", verdict("1"), "later", "2026-12-07", dir, { round: 6, rounds: 1 })).toBe(true)
    expect(acceptGold(file, "u", verdict("2"), "earlier", "2026-12-07", dir, { round: 5, rounds: 1 })).toBe(true)
    expect((JSON.parse(readFileSync(file, "utf8")) as { round: number }).round).toBe(6)
  })
})

describe("files skiair keeps beside gold for a moment", () => {
  it("clears a temporary file whose writer is gone on a later start, and keeps a live writer's and a fresh one", () => {
    const dir = project({}, exampleDir)
    expect(node(dir, "accept", "--all", "--by", "start").code).toBe(0)
    label(dir, "Save it now")
    const shapes = path.join(dir, "skiair", "shapes")
    const gone = spawnSync(process.execPath, ["-e", ""]).pid ?? 0
    const old = new Date(Date.now() - 60_000)
    const left = path.join(shapes, `button.gold.json.${String(gone)}.0.0.tmp`)
    const live = path.join(shapes, `button.gold.json.${String(process.pid)}.0.0.tmp`)
    const fresh = path.join(shapes, `button.answers.json.${String(gone)}.0.1.tmp`)
    const mine = path.join(shapes, `notes.${String(gone)}.0.0.tmp`)
    for (const file of [left, live, fresh, mine]) writeFileSync(file, "{")
    for (const file of [left, live, mine]) utimesSync(file, old, old)
    const result = node(dir, "accept", "shapes/button", "--by", "next")
    expect(result.code, result.out + result.err).toBe(0)
    expect(readdirSync(shapes).filter((name) => name.endsWith(".tmp")).sort()).toEqual([path.basename(fresh), path.basename(live), path.basename(mine)].sort())
    const later = path.join(shapes, `button.answers.json.${String(gone)}.0.2.tmp`)
    writeFileSync(later, "{")
    utimesSync(later, old, old)
    const unchanged = node(dir, "accept", "shapes/button", "--by", "next")
    expect(unchanged.code, unchanged.out + unchanged.err).toBe(0)
    expect(readdirSync(shapes)).not.toContain(path.basename(later))
  })

  it("ignored by the example's two .gitignore lines, so git add -A stages none while a lock is held", () => {
    const dir = project({}, exampleDir)
    const shapes = path.join(dir, "skiair", "shapes")
    mkdirSync(shapes, { recursive: true })
    const names = ["button.gold.json.lock", "button.gold.json.judging.lock", "button.gold.json.lock.reap-0123456789abcdef", "button.gold.json.4242.0.3.tmp", "button.answers.json.4242.1.0.tmp", "button.gold.json.lock.4242.0.1.tmp"]
    for (const name of names) writeFileSync(path.join(shapes, name), "")
    writeFileSync(path.join(shapes, "button.gold.json"), "{}\n")
    git(dir, "add", "-A")
    expect(git(dir, "status", "--porcelain").trim().split("\n")).toEqual(["A  skiair/shapes/button.gold.json"])
  })

  it("are named once per run by accept and eval when git does not ignore them, with one git call, and never outside git", () => {
    const judged = `import { adapter } from "./adapter.ts"
const judge = (id, vendor, loop) => ({ id, vendor, loop, run: async (batch) => { const out = {}; for (const ask of batch.asks) (out[ask.image] ??= {})[ask.rule] = { answer: "yes", evidence: id + " sees " + ask.rule + " on " + ask.image + " clearly" }; return out } })
export default { adapter, heldShare: 0, judges: [judge("a", "acme", true), judge("b", "globex", false)] }
`
    const notice = /^warning: git does not ignore the lock and temporary files skiair keeps beside gold.*\*\.json\.\*lock\*  \*\.json\.\*\.tmp$/m
    const plain = project({ ".gitignore": ".skiair\n", "skiair.config.mjs": judged }, exampleDir)
    const accepted = node(plain, "accept", "--all")
    expect(accepted.code, accepted.out + accepted.err).toBe(0)
    expect(accepted.err.match(new RegExp(notice.source, "gm"))).toHaveLength(1)
    label(plain, "Eval it")
    const evaluated = node(plain, "eval", "shapes/*")
    expect(evaluated.err.match(new RegExp(notice.source, "gm")), evaluated.out + evaluated.err).toHaveLength(1)
    const ignored = project({ "skiair.config.mjs": judged }, exampleDir)
    const quiet = node(ignored, "accept", "--all")
    expect(quiet.code).toBe(0)
    expect(quiet.err).not.toMatch(notice)
    const bare = mkdtempSync(path.join(tmpdir(), "skiair-bare-"))
    const loose = path.join(bare, "loose")
    mkdirSync(loose)
    for (const name of ["adapter.ts", "cards", "font.ts", "png.ts", "units"]) spawnSync(process.execPath, ["-e", `require("node:fs").cpSync(${JSON.stringify(path.join(exampleDir, name))}, ${JSON.stringify(path.join(loose, name))}, { recursive: true })`])
    writeFileSync(path.join(loose, "skiair.config.mjs"), judged)
    const outside = node(loose, "accept", "--all")
    expect(outside.code, outside.out + outside.err).toBe(0)
    expect(outside.err).not.toMatch(notice)
  })

  it.skipIf(windows)("asks git once per run, not once per unit", () => {
    const dir = project({ ".gitignore": ".skiair\n" }, exampleDir)
    const shim = mkdtempSync(path.join(tmpdir(), "skiair-git-"))
    const log = path.join(shim, "calls")
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim()
    writeFileSync(path.join(shim, "git"), `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(real)} "$@"\n`)
    chmodSync(path.join(shim, "git"), 0o755)
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, "accept", "--all", "--by", "x"], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${shim}${path.delimiter}${process.env["PATH"] ?? ""}` } })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(readFileSync(log, "utf8").trim().split("\n").filter((line) => line.startsWith("check-ignore"))).toHaveLength(1)
  })
})
