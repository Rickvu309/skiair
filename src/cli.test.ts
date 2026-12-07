import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { exampleDir, git, project, run } from "./fixture.ts"

const goldFiles = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(path.join(dir, "skiair", "shapes")).map((file) => [file, readFileSync(path.join(dir, "skiair", "shapes", file), "utf8")]),
  )

const darken = (dir: string): void => {
  const file = path.join(dir, "units", "button.json")
  writeFileSync(file, readFileSync(file, "utf8").replace('"#3b82f6"', '"#60a5fa"'))
}

describe("the shapes example, end to end", () => {
  it("lists, checks, accepts, shows and accepts again", async () => {
    const dir = project({}, exampleDir)

    const listed = await run(dir, "list")
    expect(listed.code).toBe(0)
    expect(listed.out).toContain("shapes/button  component  light, dark")
    expect(listed.out).toContain("3 units, 6 drawings")

    const fresh = await run(dir, "check")
    expect(fresh.code).toBe(1)
    expect(fresh.out).toContain("6 drawings in 3 units: 6 new")
    expect(fresh.out).toContain("skiair accept shapes/badge shapes/button shapes/chip")

    expect((await run(dir, "accept", "--all")).code).toBe(0)
    expect(goldFiles(dir)["button.gold.json"]).toMatch(/"by": "no judge",\n {6}"at": "2026-12-07"\n/)
    expect((await run(dir, "check")).code).toBe(0)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")

    darken(dir)
    const changed = await run(dir, "check")
    expect(changed.code).toBe(1)
    expect(changed.out.split("\n")[0]).toBe("changed  shapes/button  dark")
    expect(changed.out).toContain("5 same, 1 changed")

    const shown = await run(dir, "show", "shapes/button")
    expect(shown.code).toBe(1)
    expect(shown.out).toContain('shapes/button  light  same as gold')
    expect(shown.out).toContain('  fill: "#3b82f6" -> "#60a5fa"')

    expect((await run(dir, "accept", "shapes/button")).code).toBe(0)
    expect((await run(dir, "check")).code).toBe(0)

    const before = goldFiles(dir)
    const times = readdirSync(path.join(dir, "skiair", "shapes")).map((file) => statSync(path.join(dir, "skiair", "shapes", file)).mtimeMs)
    const again = await run(dir, "accept", "--all")
    expect(again.out).toContain("0 looks accepted, 0 gold files written")
    expect(goldFiles(dir)).toEqual(before)
    expect(readdirSync(path.join(dir, "skiair", "shapes")).map((file) => statSync(path.join(dir, "skiair", "shapes", file)).mtimeMs)).toEqual(times)
  })

  it("checks only the units a change reaches", async () => {
    const dir = project({}, exampleDir)
    await run(dir, "accept", "--all")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "gold")
    expect((await run(dir, "check", "--changed")).out).toBe("no unit reached by 0 changed files")

    darken(dir)
    expect((await run(dir, "check", "--changed")).out).toContain("reach named 1 units; 1 of them changed")
    const reached = await run(dir, "check", "--changed", "--json")
    expect(reached.code).toBe(1)
    const report = JSON.parse(reached.out) as { files: string[]; reach: unknown; results: { unit: string; status: string }[] }
    expect(report.files).toEqual(["units/button.json"])
    expect(report.reach).toEqual({ named: 1, changed: 1 })
    expect(report.results.map((result) => `${result.unit} ${result.status}`)).toEqual(["shapes/button same", "shapes/button changed"])

    git(dir, "commit", "-qam", "darker")
    expect((await run(dir, "check", "--changed")).code).toBe(0)
    expect((await run(dir, "check", "--changed", "--base", "HEAD~1")).code).toBe(1)
  })

  it("says how to get the gold drawing when the cache lost it", async () => {
    const dir = project({}, exampleDir)
    await run(dir, "accept", "--all")
    rmSync(path.join(dir, ".skiair"), { recursive: true })
    darken(dir)
    const shown = await run(dir, "show", "shapes/button", "--look", "dark")
    expect(shown.out).toContain("the gold drawing is not in")
    expect(shown.out).toContain("run: skiair draw shapes/button")
  })

  it("paints no picture on accept unless asked", async () => {
    const dir = project({}, exampleDir)
    await run(dir, "accept", "--all")
    darken(dir)
    const out = path.join(dir, "out")
    const shown = await run(dir, "show", "shapes/button", "--out", out)
    expect(readdirSync(path.join(out, "shapes", "button"))).toEqual(["dark.after.png"])
    expect(shown.out).toContain("no image of the gold drawing is cached")
    expect(shown.out).toContain("or accept with --images")
  })

  it("writes PNGs for draw and before and after for show", async () => {
    const dir = project({}, exampleDir)
    await run(dir, "accept", "--all", "--images")
    darken(dir)
    const out = path.join(dir, "out")
    expect((await run(dir, "draw", "shapes/b*", "--out", out)).code).toBe(0)
    expect(readdirSync(path.join(out, "shapes", "button")).sort()).toEqual(["dark.json", "dark.png", "light.json", "light.png"])
    await run(dir, "show", "shapes/button", "--look", "dark", "--out", out)
    const before = readFileSync(path.join(out, "shapes", "button", "dark.before.png"))
    const after = readFileSync(path.join(out, "shapes", "button", "dark.after.png"))
    expect([...before.subarray(1, 4)].map((byte) => String.fromCharCode(byte)).join("")).toBe("PNG")
    expect(before.equals(after)).toBe(false)
  })

  it("narrows check to --look and --case, and exits 2 when they match nothing", async () => {
    const dir = project({}, exampleDir)
    await run(dir, "accept", "--all")
    darken(dir)
    const light = await run(dir, "check", "shapes/button", "--look", "light")
    expect(light).toMatchObject({ code: 0, out: "1 drawings in 1 units: all same as gold" })
    const dark = await run(dir, "check", "--look", "dark")
    expect(dark.out).toContain("changed  shapes/button  dark")
    expect(dark.out).toContain("make it gold: skiair accept shapes/button --look dark")
    const none = await run(dir, "check", "shapes/button", "--look", "nope")
    expect(none.code).toBe(2)
    expect(none.err).toContain("no drawing of shapes/button matches --look nope")
  })

  it("names the command for usage errors and exits 2", async () => {
    const dir = project({}, exampleDir)
    expect(await run(dir, "check", "shapes/nope")).toMatchObject({ code: 2, err: "no unit matches shapes/nope; run `skiair list` to see the units" })
    expect(await run(dir, "accept")).toMatchObject({ code: 2, err: expect.stringContaining("run `skiair check`") as unknown })
    expect((await run(dir, "frobnicate")).code).toBe(2)
    expect((await run(dir, "check", "--bogus")).code).toBe(2)
  })
})


describe("a repository shared across systems", () => {
  const judged = `import { adapter } from "./adapter.ts"
const judge = (id, vendor) => ({ id, vendor, run: async (batch) => {
  const out = {}
  for (const ask of batch.asks) (out[ask.image] ??= {})[ask.rule] = { answer: "yes", evidence: id + " sees " + ask.rule + " on " + ask.image + " clearly" }
  return out
} })
export default { adapter, heldShare: 0, judges: [judge("cheap", "acme"), judge("gate", "globex")] }
`

  it("reads gold and answers checked out with CRLF line endings as the same, and rewrites neither", async () => {
    const dir = project({ "skiair.config.mjs": judged }, exampleDir)
    expect((await run(dir, "accept", "shapes/button")).code).toBe(0)
    const files = ["button.gold.json", "button.answers.json"].map((name) => path.join(dir, "skiair", "shapes", name))
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      expect(text).not.toContain("\r")
      writeFileSync(file, text.replaceAll("\n", "\r\n"))
    }
    const before = files.map((file) => readFileSync(file, "utf8"))
    expect(await run(dir, "check", "shapes/button")).toMatchObject({ code: 0, out: "2 drawings in 1 units: all same as gold" })
    expect((await run(dir, "eval", "shapes/button")).code).toBe(0)
    expect((await run(dir, "accept", "shapes/button")).code).toBe(0)
    expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before)
  })

  it("refuses a unit id holding a backslash, which names another gold file on Windows", async () => {
    const dir = project({ "skiair.config.mjs": `export default { adapter: { units: () => [{ id: "a\\\\b" }], looks: () => [{ id: "x" }], draw: () => ({ data: 1 }) } }` })
    const result = await run(dir, "accept", "--all")
    expect(result.code).toBe(2)
    expect(result.err).toBe("units() lists the unit a\\b, whose id holds a backslash, which names another gold file on Windows than on Linux and macOS; use / between the parts of an id")
    expect(readdirSync(dir)).not.toContain("skiair")
  })
})
