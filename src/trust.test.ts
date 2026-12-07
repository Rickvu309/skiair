import { execFile } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { gzipSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { git, node, project, run } from "./fixture.ts"

const write = (dir: string, file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  writeFileSync(path.join(dir, file), text)
}

const commit = (dir: string, what: string): void => {
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", what)
}

const fromFile = `import { readFileSync } from "node:fs"
const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8").trim()`

const goldOf = (dir: string, unit: string): { unit: string; looks: Record<string, { data: string; by: string }> } =>
  JSON.parse(readFileSync(path.join(dir, "skiair", `${unit}.gold.json`), "utf8")) as never

describe("a drawing that changed is never called same", () => {
  it("refuses data that is not plain JSON instead of hashing it as {}", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
export default { adapter: { units: () => [{ id: "chart" }], looks: () => [{ id: "plain" }],
  draw: () => ({ data: { series: new Map([["revenue", Number(read("v.txt"))]]) } }) } }`,
      "v.txt": "1",
    })
    const checked = await run(dir, "check")
    expect(checked.code).toBe(1)
    expect(checked.out).toContain("error  chart  plain  drawing data is not JSON at series: Map")
  })

  it("passes reach every changed path in the repository when the root is a subfolder", async () => {
    const dir = project({
      "shared/theme.json": '{"fill":"#000"}',
      "app/skiair.config.mjs": `import { readFileSync, appendFileSync } from "node:fs"
export default { adapter: { units: () => [{ id: "button" }], looks: () => [{ id: "plain" }],
  draw: () => ({ data: JSON.parse(readFileSync(new URL("../shared/theme.json", import.meta.url), "utf8")) }),
  reach: (files) => { appendFileSync(new URL("reach.log", import.meta.url), JSON.stringify(files) + "\\n"); return files.some((file) => file.startsWith("shared/")) ? ["button"] : [] } } }`,
    })
    const app = path.join(dir, "app")
    await run(app, "accept", "--all")
    write(dir, ".gitignore", ".skiair\nreach.log\n")
    commit(dir, "gold")
    write(dir, "shared/theme.json", '{"fill":"#f00"}')
    const checked = await run(app, "check", "--changed")
    expect(checked.code).toBe(1)
    expect(checked.out).toContain("changed  button  plain")
    expect(readFileSync(path.join(app, "reach.log"), "utf8").trim()).toBe('["shared/theme.json"]')
  })

  it("reports the gold of a unit the adapter no longer lists as gone, and drops it only when named", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
export default { adapter: { units: () => read("units.txt").split(" ").map((id) => ({ id })), looks: () => [{ id: "x" }, { id: "y" }],
  draw: (unit, look) => ({ data: unit.id + look.id }) } }`,
      "units.txt": "a b",
    })
    await run(dir, "accept", "--all")
    write(dir, "units.txt", "a")
    const checked = await run(dir, "check")
    expect(checked.code).toBe(1)
    expect(checked.out).toContain("gone  b  x")
    expect(checked.out).toContain("4 drawings in 2 units: 2 same, 2 gone")
    expect(checked.out).not.toContain("make it gold")
    expect(checked.out).toContain("drop the gold of what is gone: skiair accept b")
    const all = await run(dir, "accept", "--all")
    expect(all.code).toBe(1)
    expect(all.out).toContain("skiair/b.gold.json holds the gold of b, which units() no longer lists; drop it with: skiair accept b")
    expect(existsSync(path.join(dir, "skiair", "b.gold.json"))).toBe(true)
    const globbed = await run(dir, "accept", "*")
    expect(globbed.code).toBe(1)
    expect(globbed.out).toContain("skiair/b.gold.json holds the gold of b, which units() no longer lists; drop it with: skiair accept b")
    expect(existsSync(path.join(dir, "skiair", "b.gold.json"))).toBe(true)
    const named = await run(dir, "accept", "b")
    expect(named.out).toContain("dropped  b  x")
    expect(existsSync(path.join(dir, "skiair", "b.gold.json"))).toBe(false)
    expect((await run(dir, "check")).code).toBe(0)
  })

  it("reports gold in a folder whose every unit is gone, wherever the gold globs say gold lives", async () => {
    const config = (globs: string) => `${fromFile}
export default { ${globs} adapter: { units: () => read("units.txt").split(" ").map((id) => ({ id })), looks: () => [{ id: "x" }],
  goldPath: (unit) => "src/" + unit.id.split("/")[0] + "/__gold__/" + unit.id.split("/")[1] + ".json", draw: (unit) => ({ data: unit.id }) } }`
    const dir = project({ "skiair.config.mjs": config(`gold: ["src/*/__gold__/*.json"],`), "units.txt": "charts/bar charts/pie cards/one" })
    expect((await run(dir, "accept", "--all")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    write(dir, "units.txt", "cards/one")
    for (const args of [["check"], ["check", "--changed"]]) {
      const checked = await run(dir, ...args)
      expect(checked.code, args.join(" ")).toBe(1)
      expect(checked.out, args.join(" ")).toContain("gone  charts/bar  x")
      expect(checked.out, args.join(" ")).toContain("gone  charts/pie  x")
    }
    const all = await run(dir, "accept", "--all")
    expect(all.code).toBe(1)
    expect(all.out).toContain("src/charts/__gold__/pie.json holds the gold of charts/pie, which units() no longer lists")
    const outside = project({ "skiair.config.mjs": config(""), "units.txt": "charts/bar" })
    const refused = await run(outside, "check")
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('the gold file of unit charts/bar, src/charts/__gold__/bar.json, matches no glob in gold (skiair/**/*.gold.json)')
  })

  it("deletes only gold skiair wrote, refuses a glob with .., and names committed gold the globs no longer cover", async () => {
    const config = (globs: string, folder: string) => `${fromFile}
export default { gold: ${globs}, adapter: { units: () => read("units.txt").split(" ").map((id) => ({ id })), looks: () => [{ id: "x" }],
  goldPath: (unit) => "${folder}/" + unit.id + ".json", draw: (unit) => ({ data: unit.id }) } }`
    const broad = project({ "skiair.config.mjs": config('["src/**/*.json"]', "src/gold"), "units.txt": "a b", "src/config/measure.json": '{ "unit": "cm", "scale": 2 }\n' })
    expect((await run(broad, "accept", "--all")).code).toBe(0)
    expect((await run(broad, "check")).code).toBe(0)
    expect((await run(broad, "accept", "cm")).code).toBe(2)
    expect(existsSync(path.join(broad, "src", "config", "measure.json"))).toBe(true)
    const leaving = project({ "skiair.config.mjs": config('["gold/**/*.json", "gold/../../outside/*.json"]', "gold"), "units.txt": "a" })
    const refused = await run(leaving, "check")
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('the gold glob gold/../../outside/*.json holds "..", so it can reach outside the root')
    const stale = project({ "skiair.config.mjs": config('["v1/*.json"]', "v1"), "units.txt": "a b" })
    await run(stale, "accept", "--all")
    commit(stale, "gold in v1")
    write(stale, "v2.config.mjs", config('["v2/*.json"]', "v2"))
    await run(stale, "accept", "--all", "--config", "v2.config.mjs")
    const checked = await run(stale, "check", "--config", "v2.config.mjs")
    expect(checked.code).toBe(0)
    expect(checked.err).toBe(
      "warning: v1/a.json, v1/b.json hold skiair gold outside the gold globs (v2/*.json), so check cannot see them; add their folder to gold in the config, or delete them",
    )
  })

  it("reports a draw that ends its thread as an error of that unit, on one thread or many", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
export default { adapter: { units: () => Array.from({ length: 12 }, (_, i) => ({ id: "u" + i })), looks: () => [{ id: "a" }],
  draw: (unit) => { if (unit.id === "u7" && read("exit.txt") === "yes") process.exit(0); return { data: read("v.txt") + unit.id } } } }`,
      "v.txt": "1",
      "exit.txt": "no",
    })
    await run(dir, "accept", "--all")
    write(dir, "v.txt", "2")
    write(dir, "exit.txt", "yes")
    const two = await run(dir, "check", "u1", "u7", "--jobs", "1")
    expect(two.code).toBe(1)
    expect(two.out).toContain("changed  u1  a")
    expect(two.out).toMatch(/error {4}u7 {2}a {2}draw ended its worker thread \(exit code 0\)/)
    const many = await run(dir, "check", "--jobs", "4", "--json")
    expect(many.code).toBe(1)
    const report = JSON.parse(many.out) as { results: { unit: string; status: string }[] }
    expect(report.results.filter((result) => result.status === "error").map((result) => result.unit)).toEqual(["u7"])
    expect(report.results.filter((result) => result.status === "changed")).toHaveLength(11)
  })

  it("checks every unit when reach answers with anything but known unit ids, and says so", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
export default { adapter: { units: () => [{ id: "a" }], looks: () => [{ id: "plain" }], draw: () => ({ data: read("a.txt") }),
  reach: () => { const mode = read("mode.txt"); if (mode === "throw") throw new Error("boom"); return mode === "null" ? null : mode === "string" ? "a" : ["typo"] } } }`,
      "a.txt": "x",
      "mode.txt": "null",
    })
    await run(dir, "accept", "--all")
    commit(dir, "gold")
    write(dir, "a.txt", "y")
    const said = {
      null: "reach returned null, not a list of unit ids, so every unit was checked",
      string: "reach returned a string, not a list of unit ids, so every unit was checked",
      typo: "reach named typo, which is no unit, so every unit was checked",
      throw: "reach failed: boom; every unit was checked",
    }
    for (const [mode, line] of Object.entries(said)) {
      write(dir, "mode.txt", mode)
      const checked = await run(dir, "check", "--changed")
      expect(checked.code, mode).toBe(1)
      expect(checked.out, mode).toContain("changed  a  plain")
      expect(checked.out, mode).toContain(line)
    }
  })

  it("shows reach both paths of a rename and checks a unit whose gold file changed", async () => {
    const dir = project({
      "skiair.config.mjs": `import { appendFileSync, existsSync, readFileSync } from "node:fs"
const css = (id) => new URL("src/" + id + ".css", import.meta.url)
export default { adapter: { units: () => [{ id: "a" }, { id: "b" }], looks: () => [{ id: "plain" }],
  draw: (unit) => ({ data: existsSync(css(unit.id)) ? readFileSync(css(unit.id), "utf8") : "missing" }),
  reach: (files) => { appendFileSync(new URL("reach.log", import.meta.url), JSON.stringify(files) + "\\n"); return files.flatMap((file) => /^src\\/(\\w)\\.css$/.exec(file)?.slice(1) ?? []) } } }`,
      "src/a.css": "red",
      "src/b.css": "blue",
      ".gitignore": ".skiair\nreach.log\n",
    })
    await run(dir, "accept", "--all")
    commit(dir, "gold")
    git(dir, "mv", "src/a.css", "src/c.css")
    const renamed = await run(dir, "check", "--changed")
    expect(renamed.code).toBe(1)
    expect(renamed.out).toContain("changed  a  plain")
    expect(readFileSync(path.join(dir, "reach.log"), "utf8").trim().split("\n").at(-1)).toBe('["src/a.css","src/c.css"]')
    commit(dir, "rename")
    expect((await run(dir, "check", "--changed", "--base", "HEAD~1")).out).toContain("changed  a  plain")
    git(dir, "reset", "-q", "--hard", "HEAD~1")
    const file = path.join(dir, "skiair", "b.gold.json")
    writeFileSync(file, readFileSync(file, "utf8").replace(/"sha256:[0-9a-f]+"/, `"sha256:${"0".repeat(64)}"`))
    const edited = await run(dir, "check", "--changed")
    expect(edited.code).toBe(1)
    expect(edited.out).toContain("changed  b  plain")
  })
})

describe("accepted gold is never lost", () => {
  it("keeps both looks when two agents accept different looks of one unit at once", async () => {
    const dir = project({
      "skiair.config.mjs": `import { readFileSync } from "node:fs"
export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }, { id: "b" }],
  draw: async (unit, look) => { await new Promise((done) => setTimeout(done, 200)); return { data: readFileSync(new URL(look.id + ".txt", import.meta.url), "utf8") } } } }`,
      "a.txt": "0",
      "b.txt": "0",
    })
    await run(dir, "accept", "--all")
    const entry = pathToFileURL(path.join(import.meta.dirname, "index.ts")).href
    const script = `import { runCli } from ${JSON.stringify(entry)}
process.exitCode = await runCli(process.argv.slice(1), { out: () => {}, err: (line) => console.error(line) })`
    const accept = (look: string, by: string) =>
      promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, "accept", "u", "--look", look, "--by", by, "--jobs", "1"], { cwd: dir })
    for (let round = 1; round <= 3; round++) {
      write(dir, "a.txt", String(round))
      write(dir, "b.txt", String(round))
      await Promise.all([accept("a", "agentA"), accept("b", "agentB")])
      const checked = await run(dir, "check")
      expect(checked.out, `round ${String(round)}`).toBe("2 drawings in 1 units: all same as gold")
      expect(Object.values(goldOf(dir, "u").looks).map((look) => look.by)).toEqual(["agentA", "agentB"])
    }
    expect(readdirSync(path.join(dir, "skiair"))).toEqual(["u.gold.json"])
  }, 20_000)

  it("refuses unit ids and gold paths that share a file or leave the root", async () => {
    const ids = project({
      "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "x/./y" }, { id: "x/y" }], looks: () => [{ id: "plain" }], draw: (unit) => ({ data: unit.id }) } }`,
    })
    expect(await run(ids, "accept", "--all")).toMatchObject({
      code: 2,
      err: "units x/./y and x/y share the gold file skiair/x/y.gold.json; give each unit its own id, or its own goldPath",
    })
    const escaped = project({
      "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "../../escaped" }], looks: () => [{ id: "plain" }], draw: (unit) => ({ data: unit.id }) } }`,
    })
    expect(await run(escaped, "accept", "--all")).toMatchObject({ code: 2, err: expect.stringContaining("the gold file of unit ../../escaped is outside the root") as unknown })
    expect(existsSync(path.join(escaped, "..", "escaped.gold.json"))).toBe(false)
    const shared = project({
      "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "one" }, { id: "two" }], looks: () => [{ id: "plain" }], draw: (unit) => ({ data: unit.id }), goldPath: () => "skiair/all.gold.json" } }`,
    })
    expect(await run(shared, "check")).toMatchObject({ code: 2, err: expect.stringContaining("units one and two share the gold file skiair/all.gold.json") as unknown })
  })

  it("reads a gold file only for the unit it names", async () => {
    const dir = project({
      "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "one" }, { id: "two" }], looks: () => [{ id: "plain" }], draw: () => ({ data: 1 }) } }`,
    })
    await run(dir, "accept", "--all")
    writeFileSync(path.join(dir, "skiair", "two.gold.json"), readFileSync(path.join(dir, "skiair", "one.gold.json"), "utf8"))
    const checked = await run(dir, "check")
    expect(checked.code).toBe(1)
    expect(checked.out).toContain("skiair/two.gold.json holds the gold of one, not two")
  })
})

describe("the rest", () => {
  it("keeps the gold drawing a changed look needs, so show can say what changed", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
import { createHash } from "node:crypto"
const noise = (seed) => { let h = seed, out = ""; for (let i = 0; i < 5000; i++) { h = createHash("sha256").update(h).digest("hex"); out += h } return out }
export default { cacheMegabytes: 1, adapter: { units: () => ["a", "b", "c", "d", "e", "f"].map((id) => ({ id })), looks: () => [{ id: "x" }],
  draw: (unit) => ({ data: { noise: noise(unit.id), v: unit.id === "a" ? read("v.txt") : "1" } }) } }`,
      "v.txt": "1",
    })
    await run(dir, "accept", "--all")
    write(dir, "v.txt", "2")
    expect((await run(dir, "check")).out).toContain("changed  a  x")
    const shown = await run(dir, "show", "a")
    expect(shown.out).toContain('  v: "1" -> "2"')
    const cache = path.join(dir, ".skiair", "cache")
    expect(readdirSync(cache).reduce((sum, file) => sum + statSync(path.join(cache, file)).size, 0)).toBeLessThanOrEqual(1024 * 1024)
  })

  it("exits 2 naming the looks when --look or --case matches nothing", async () => {
    const dir = project({
      "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }, { id: "b", case: "wide" }], draw: () => ({ data: 1 }) } }`,
    })
    for (const command of ["show", "draw", "accept"]) {
      expect(await run(dir, command, "u", "--look", "nope"), command).toMatchObject({
        code: 2,
        err: "no drawing of u matches --look nope; its looks are a, b and its cases wide",
      })
    }
    expect((await run(dir, "accept", "u", "--case", "tall")).err).toBe("no drawing of u matches --case tall; its looks are a, b and its cases wide")
  })

  it("treats a damaged, wrong or read-only cache as a warning that changes no answer", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "x" }], draw: () => ({ data: { fill: read("v.txt") } }) } }`,
      "v.txt": "red",
    })
    await run(dir, "accept", "--all")
    write(dir, "v.txt", "blue")
    const gold = goldOf(dir, "u").looks["x"]?.data.slice("sha256:".length) ?? ""
    const cached = path.join(dir, ".skiair", "cache", `${gold}.json.gz`)
    writeFileSync(cached, readFileSync(cached).subarray(0, 10))
    const truncated = await run(dir, "show", "u")
    expect(truncated.code).toBe(1)
    expect(truncated.out).toContain("the gold drawing is not in")
    expect(truncated.err).toContain(`warning: the cached drawing sha256:${gold.slice(0, 12)} could not be read`)
    writeFileSync(cached, gzipSync('{"fill":"blue"}'))
    const wrong = await run(dir, "show", "u")
    expect(wrong.out).not.toContain("fill")
    expect(wrong.out).toContain("the gold drawing is not in")
    expect(wrong.err).toContain(`warning: the cached drawing sha256:${gold.slice(0, 12)} does not match its digest`)
    rmSync(path.join(dir, ".skiair"), { recursive: true })
    mkdirSync(path.join(dir, ".skiair", process.platform === "win32" ? "" : "cache"), { recursive: true })
    if (process.platform === "win32") writeFileSync(path.join(dir, ".skiair", "cache"), "a file where the cache folder goes, since Windows has no read-only folders")
    else chmodSync(path.join(dir, ".skiair", "cache"), 0o555)
    try {
      const readOnly = await run(dir, "check")
      expect(readOnly.out).toContain("changed  u  x")
      expect(readOnly.err).toContain("warning: could not write the cache")
    } finally {
      if (process.platform !== "win32") chmodSync(path.join(dir, ".skiair", "cache"), 0o755)
    }
  })

  it("reports a draw that never returns as an error after the time limit", async () => {
    const dir = project({
      "skiair.config.mjs": `export default { timeoutSeconds: 1, adapter: { units: () => [{ id: "a" }, { id: "b" }, { id: "c" }], looks: () => [{ id: "x" }],
  draw: (unit) => unit.id === "b" ? new Promise(() => {}) : unit.id === "c" ? (() => { for (;;) {} })() : { data: 1 } } }`,
    })
    const checked = await run(dir, "check", "--jobs", "2")
    expect(checked.code).toBe(1)
    expect(checked.out).toContain("new    a  x")
    expect(checked.out).toContain("error  b  x  draw did not finish within timeoutSeconds, 1 s")
    expect(checked.out).toContain("error  c  x  draw did not finish within timeoutSeconds, 1 s")
  }, 20_000)

  it("does not let a synchronous draw run past the time limit", async () => {
    const dir = project({
      "skiair.config.mjs": `export default { timeoutSeconds: 1, adapter: { units: () => [{ id: "fast" }, { id: "slow" }], looks: () => [{ id: "x" }],
  draw: (unit) => { if (unit.id === "slow") { const end = Date.now() + 1900; while (Date.now() < end); } return { data: unit.id } } } }`,
    })
    const checked = await run(dir, "check", "--jobs", "1")
    expect(checked.out).toContain("new    fast  x")
    expect(checked.out).toContain("error  slow  x  draw did not finish within timeoutSeconds, 1 s")
  }, 20_000)

  it("starts no more threads than drawings", async () => {
    const dir = project({
      "skiair.config.mjs": `import { appendFileSync } from "node:fs"
import { threadId } from "node:worker_threads"
appendFileSync(new URL("loads.log", import.meta.url), threadId + "\\n")
export default { adapter: { units: () => [{ id: "a" }], looks: () => [{ id: "x" }], draw: () => ({ data: 1 }) } }`,
    })
    expect((await run(dir, "check", "--jobs", "300")).code).toBe(1)
    expect(readFileSync(path.join(dir, "loads.log"), "utf8").trim().split("\n").length).toBeLessThanOrEqual(2)
  })

  it("says in one line what an adapter did wrong, naming the unit", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
export default { adapter: { units: () => [{ id: "u" }, { id: "bad" }],
  looks: (unit) => { if (unit.id === "bad") throw new Error("looks broke"); return [{ id: "x" }] }, draw: () => ({ data: 1 }) } }`,
    })
    expect(await run(dir, "list")).toMatchObject({ code: 1, out: expect.stringContaining("bad  error: looks() failed: looks broke") as unknown })
    expect((await run(dir, "check")).out).toContain("error  bad  *  looks() failed: looks broke")
    const clone = project({
      "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "u", size: () => 1 }, { id: "v" }], looks: () => [{ id: "a" }], draw: (unit) => ({ data: unit.id }) } }`,
    })
    const checked = await run(clone, "check")
    expect(checked.code).toBe(1)
    expect(checked.out).toMatch(/error {2}u {2}a {2}unit u or its look cannot cross to a worker thread: .*could not be cloned/)
    expect(checked.out).toContain("new    v  a")
  })

  it("refuses a look whose case is not text in one line naming the unit and the look, exit 2", async () => {
    const dir = project({
      "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a", case: 3 }], draw: () => ({ data: 1 }) } }`,
    })
    for (const command of ["check", "accept", "draw"]) {
      expect(await run(dir, command, "u"), command).toEqual({ code: 2, out: "", err: "looks() of unit u gives look a the case 3; a case is text, or left out" })
    }
    expect(JSON.parse((await run(dir, "accept", "u", "--json")).out)).toEqual({ error: "looks() of unit u gives look a the case 3; a case is text, or left out" })
  })

  it("writes one JSON document for a setup error, and one line outside a repository", async () => {
    const dir = project({ "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "x" }], draw: () => ({ data: 1 }) } }` })
    for (const args of [["check", "nope"], ["show"], ["check", "--jobs", "0"], ["frob"], ["check", "--bogus"]]) {
      const result = await run(dir, ...args, "--json")
      expect(result.code, args.join(" ")).toBe(2)
      expect(JSON.parse(result.out), args.join(" ")).toMatchObject({ error: expect.any(String) as unknown })
    }
    rmSync(path.join(dir, ".git"), { recursive: true })
    expect(await run(dir, "check", "--changed")).toMatchObject({ code: 2, err: `check --changed compares with git, and ${dir} is not in a git repository` })
    git(dir, "init", "-q")
    expect(await run(dir, "check", "--changed")).toMatchObject({ code: 2, err: "--base HEAD is not a commit in this repository; pass --base <ref> that is" })
  })

  it("says plainly when two draws of one look differ", async () => {
    const dir = project({
      "skiair.config.mjs": `let n = 0
export default { adapter: { units: () => Array.from({ length: 8 }, (_, i) => ({ id: "u" + i })), looks: () => [{ id: "a" }], draw: (unit) => ({ data: { id: unit.id, order: n++ } }) } }`,
    })
    const accepted = await run(dir, "accept", "--all", "--jobs", "1")
    expect(accepted.err).toMatch(/two draws of u\d+ a differ, so its draw is not deterministic/)
    const checked = await run(dir, "check", "--jobs", "2")
    expect(checked.code).toBe(1)
    expect(checked.err).toMatch(/two draws of u\d+ a differ, so its draw is not deterministic/)
  })

  it("quotes unit ids in the commands it prints, and takes an id that looks like a glob as itself", async () => {
    const dir = project({
      "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "has space" }, { id: "a[1]" }, { id: "a1" }], looks: () => [{ id: "x" }], draw: (unit) => ({ data: unit.id }) } }`,
    })
    expect((await run(dir, "check")).out).toContain("make it gold: skiair accept 'has space' 'a[1]' a1")
    expect((await run(dir, "accept", "a[1]")).out).toContain("accepted  a[1]  x")
    expect(existsSync(path.join(dir, "skiair", "a1.gold.json"))).toBe(false)
  })

  it("prints one line, not a stack, for a worker that cannot load in a spawned skiair", () => {
    const dir = project({ "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "x" }], draw: () => process.exit(3) } }` })
    const result = node(dir, "check")
    expect(result.code).toBe(1)
    expect(result.out).toContain("error  u  x  draw ended its worker thread (exit code 3)")
    expect(result.err).toBe("")
  })

  it("prints accept --all when every unit of the project is to accept", async () => {
    const dir = project({
      "skiair.config.mjs": `export default { adapter: { units: () => Array.from({ length: 12 }, (_, i) => ({ id: "u" + i })), looks: () => [{ id: "x" }], draw: (unit) => ({ data: unit.id }) } }`,
    })
    const checked = await run(dir, "check")
    expect(checked.out).toContain("make it gold: skiair accept --all")
    expect(checked.out).not.toContain("accept u0")
  })

  it("sends a gold file with a merge conflict back to the gold file, not the adapter", async () => {
    const dir = project({ "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "plain" }], draw: () => ({ data: 1 }) } }` })
    await run(dir, "accept", "--all")
    const file = path.join(dir, "skiair", "u.gold.json")
    const text = readFileSync(file, "utf8")
    writeFileSync(file, `<<<<<<< HEAD\n${text}=======\n${text}>>>>>>> theirs\n`)
    for (const command of ["check", "accept"]) {
      const result = await run(dir, command, ...(command === "accept" ? ["--all"] : []))
      expect(result.code, command).toBe(1)
      expect(result.out, command).toContain("skiair/u.gold.json holds a merge conflict")
      expect(result.out, command).not.toContain("fix the adapter")
      expect(result.out, command).toContain(`fix the gold file, then run: skiair ${command} u`)
    }
  })

  it("says a reach that fell back to every unit proves nothing about how sharp it is", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
export default { adapter: { units: () => [{ id: "a" }, { id: "b" }], looks: () => [{ id: "x" }], draw: (unit) => ({ data: read(unit.id + ".txt") }), reach: () => undefined } }`,
      "a.txt": "1",
      "b.txt": "1",
      ".gitignore": ".skiair\n",
    })
    await run(dir, "accept", "--all")
    commit(dir, "gold")
    write(dir, "b.txt", "2")
    const verified = await run(dir, "reach", "--verify")
    expect(verified.code).toBe(1)
    expect(verified.out).not.toContain("reach named every unit that changed")
    expect(verified.out).toContain("reach named no list, so every unit counts as reached; that proves nothing about how sharp reach is")
  })

  it("verifies reach against a full check and names each unit it missed", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
export default { adapter: { units: () => [{ id: "a" }, { id: "b" }, { id: "c" }], looks: () => [{ id: "x" }], draw: (unit) => ({ data: read(unit.id === "c" ? "a.txt" : unit.id + ".txt") }),
  reach: (files) => files.flatMap((file) => /^(\\w)\\.txt$/.exec(file)?.slice(1) ?? []) } }`,
      "a.txt": "1",
      "b.txt": "1",
      ".gitignore": ".skiair\n",
    })
    await run(dir, "accept", "--all")
    commit(dir, "gold")
    write(dir, "b.txt", "2")
    expect(await run(dir, "reach", "--verify")).toMatchObject({ code: 0, out: expect.stringContaining("reach named every unit that changed: b") as unknown })
    write(dir, "a.txt", "2")
    const missed = await run(dir, "reach", "--verify")
    expect(missed.code).toBe(1)
    expect(missed.out).toContain("reach missed 1 of the 3 units that changed: c")
  })

  it("accepts only what check --changed names", async () => {
    const dir = project({
      "skiair.config.mjs": `${fromFile}
export default { adapter: { units: () => [{ id: "a" }, { id: "b" }], looks: () => [{ id: "x" }], draw: (unit) => ({ data: read(unit.id + ".txt") }),
  reach: (files) => files.flatMap((file) => /^(\\w)\\.txt$/.exec(file)?.slice(1) ?? []) } }`,
      "a.txt": "1",
      "b.txt": "1",
      ".gitignore": ".skiair\n",
    })
    await run(dir, "accept", "--all")
    commit(dir, "gold")
    write(dir, "a.txt", "2")
    git(dir, "commit", "-qam", "mine")
    write(dir, "b.txt", "2")
    git(dir, "update-index", "--assume-unchanged", "b.txt")
    const accepted = await run(dir, "accept", "--changed", "--base", "HEAD~1")
    expect(accepted.code).toBe(0)
    expect(accepted.out).toContain("accepted  a  x")
    expect(accepted.out).not.toContain("  b  ")
    expect((await run(dir, "check", "b")).out).toContain("changed  b  x")
  })
})
