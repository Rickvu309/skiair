import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { runCli } from "./cli.ts"
import { exampleDir, git, project, run } from "./fixture.ts"

const edit = (dir: string, file: string, from: string, to: string): void => {
  const at = path.join(dir, file)
  writeFileSync(at, readFileSync(at, "utf8").replace(from, to))
}

const commit = (dir: string, what: string): void => {
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", what)
}

const overflowing = JSON.stringify({
  kind: "component",
  label: "Quarterly revenue",
  width: 96,
  height: 28,
  radius: 6,
  looks: { light: { page: "#ffffff", fill: "#f1f5f9", text: "#0f172a" }, dark: { page: "#0b1120", fill: "#1e293b", text: "#e2e8f0" } },
})

const many = (count: number, extra = ""): string => `import { readFileSync } from "node:fs"
import path from "node:path"
const read = (name) => readFileSync(path.join(import.meta.dirname, name), "utf8").trim()
export default {
  ${extra}
  adapter: {
    units: () => Array.from({ length: ${String(count)} }, (_, index) => ({ id: "u" + String(index).padStart(2, "0") })),
    looks: () => [{ id: "x" }],
    draw: (unit) => ({ data: read("v.txt") + unit.id }),
    reach: (files) => (files.includes("v.txt") ? Array.from({ length: ${String(count)} }, (_, index) => "u" + String(index).padStart(2, "0")) : []),
  },
}
`

describe("draw --json", () => {
  it("streams one document a drawing at a time instead of building one string", async () => {
    const dir = project({}, exampleDir)
    const out: string[] = []
    const code = await runCli(["draw", "shapes/*", "--json"], { out: (line) => out.push(line), err: () => undefined }, { cwd: dir })
    expect(code).toBe(0)
    expect(out.length).toBeGreaterThan(6)
    const drawn = JSON.parse(out.join("\n")) as { unit: string; look: string; data: unknown }[]
    expect(drawn.map((each) => `${each.unit} ${each.look}`)).toEqual([
      "shapes/badge light",
      "shapes/badge dark",
      "shapes/button light",
      "shapes/button dark",
      "shapes/chip light",
      "shapes/chip dark",
    ])
  })
})

describe("findings in gold", () => {
  it("accepts a unit with findings and records them, passes them on check, fails a new one, and shows both", async () => {
    const dir = project({ "units/badge.json": overflowing }, exampleDir)
    const accepted = await run(dir, "accept", "shapes/badge")
    expect(accepted.code).toBe(0)
    expect(accepted.out).toContain("accepted  shapes/badge  light  1 finding: overflow")
    const gold = JSON.parse(readFileSync(path.join(dir, "skiair", "shapes", "badge.gold.json"), "utf8"))
    expect(gold.looks.light.findings).toEqual([{ code: "overflow", message: "label needs 119px, the box gives 72px", at: "label" }])
    expect((await run(dir, "check", "shapes/badge")).code).toBe(0)

    edit(dir, "units/badge.json", '"width":96', '"width":90')
    const checked = await run(dir, "check", "shapes/badge")
    expect(checked.code).toBe(1)
    expect(checked.out).toContain("changed  shapes/badge  light")
    expect(checked.out).not.toContain("findings only")

    const shown = await run(dir, "show", "shapes/badge", "--look", "light")
    expect(shown.out).toContain("  finding in gold  overflow  label needs 119px, the box gives 72px (at label)")
    expect(shown.out).toContain("  finding now      overflow  label needs 119px, the box gives 66px (at label)")
  })

  it("fails check on a finding gold does not hold even when the data is the same", async () => {
    const dir = project(
      {
        "skiair.config.mjs": `import { existsSync } from "node:fs"
import path from "node:path"
const flag = path.join(import.meta.dirname, "flag")
export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "x" }],
  draw: () => ({ data: 1, findings: existsSync(flag) ? [{ code: "overlap", message: "two labels overlap" }] : [] }) } }`,
      },
    )
    expect((await run(dir, "accept", "u")).code).toBe(0)
    writeFileSync(path.join(dir, "flag"), "")
    const checked = await run(dir, "check")
    expect(checked.code).toBe(1)
    expect(checked.out).toContain("changed  u  x  findings only, data same as gold")
    const shown = await run(dir, "show", "u")
    expect(shown.out).toContain("  finding now      overlap  two labels overlap")
  })

  it("refuses every finding when the config says findings: refuse", async () => {
    const dir = project({ "units/chip.json": overflowing, "skiair.config.ts": `import { adapter } from "./adapter.ts"\nexport default { adapter, findings: "refuse" }\n` }, exampleDir)
    const refused = await run(dir, "accept", "shapes/chip")
    expect(refused.code).toBe(1)
    expect(refused.out).toContain("refused  shapes/chip  finding")
    expect(existsSync(path.join(dir, "skiair", "shapes", "chip.gold.json"))).toBe(false)
  })
})

describe("a check that reaches nothing", () => {
  it("starts no worker thread", async () => {
    const dir = project(
      {
        "watched.config.ts": `import { appendFileSync, existsSync } from "node:fs"
import path from "node:path"
import { isMainThread } from "node:worker_threads"
import { adapter } from "./adapter.ts"
const marker = path.join(import.meta.dirname, "workers.txt")
if (!isMainThread) appendFileSync(marker, "x")
if (isMainThread) for (const until = Date.now() + 3000; Date.now() < until && !existsSync(marker); ) await new Promise((done) => setTimeout(done, 20))
export default { adapter }
`,
        ".gitignore": "workers.txt\n",
      },
      exampleDir,
    )
    await run(dir, "accept", "--all")
    commit(dir, "gold")
    const marker = path.join(dir, "workers.txt")
    rmSync(marker, { force: true })
    const checked = await run(dir, "check", "--changed", "--config", "watched.config.ts")
    expect(checked.out).toBe("no unit reached by 0 changed files")
    expect(existsSync(marker)).toBe(false)
  })
})

describe("show", () => {
  it("says once that the gold drawings are not cached, and names the accept once", async () => {
    const dir = project({}, exampleDir)
    await run(dir, "accept", "--all")
    rmSync(path.join(dir, ".skiair"), { recursive: true })
    edit(dir, "units/button.json", "Save changes", "Save it now")
    const shown = await run(dir, "show", "shapes/button")
    expect(shown.out.split("\n").filter((line) => line.includes("not in .skiair/cache"))).toHaveLength(1)
    expect(shown.out.split("\n").filter((line) => line.startsWith("make it gold"))).toEqual(["make it gold: skiair accept shapes/button"])
  })
})

describe("hints", () => {
  it("use the command words the config gives", async () => {
    const dir = project({ "skiair.config.ts": `import { adapter } from "./adapter.ts"\nexport default { adapter, commands: { accept: "pnpm skiair:accept", show: "pnpm skiair:show" } }\n` }, exampleDir)
    const fresh = await run(dir, "check")
    expect(fresh.out).toContain("make it gold: pnpm skiair:accept shapes/badge shapes/button shapes/chip")
    await run(dir, "accept", "--all")
    edit(dir, "units/button.json", '"#3b82f6"', '"#60a5fa"')
    const changed = await run(dir, "check")
    expect(changed.out).toContain("see what changed: pnpm skiair:show shapes/button")
  })

  it("refuse command words that are not text", async () => {
    const dir = project({ "skiair.config.ts": `import { adapter } from "./adapter.ts"\nexport default { adapter, commands: { accept: 3 } }\n` }, exampleDir)
    const result = await run(dir, "check")
    expect(result.code).toBe(2)
    expect(result.err).toContain("commands")
  })

  it("never suggest accept --changed while the checkout has changes the check did not make, and say why", async () => {
    const dir = project({ "skiair.config.mjs": many(12), "v.txt": "a" })
    await run(dir, "accept", "--all")
    commit(dir, "gold")
    writeFileSync(path.join(dir, "v.txt"), "b")
    const dirty = await run(dir, "check", "--changed")
    expect(dirty.code).toBe(1)
    expect(dirty.out).not.toContain("accept --changed")
    expect(dirty.out).toContain("make it gold: skiair accept u00 u01 u02 u03 u04 u05 u06 u07 u08 u09 u10 u11")
    expect(dirty.out).toContain("not --changed: the checkout has changes that are not committed")
    commit(dir, "b")
    const clean = await run(dir, "check", "--changed", "--base", "HEAD~1")
    expect(clean.out).toContain("make it gold: skiair accept --changed --base 'HEAD~1'")
  })
})

const reading = `import { readFileSync } from "node:fs"
import path from "node:path"
const read = (name) => readFileSync(path.join(import.meta.dirname, name), "utf8").trim()
export default {
  adapter: {
    units: () => [{ id: "a" }, { id: "b" }, { id: "c" }],
    looks: () => [{ id: "x" }],
    draw: (unit) => (unit.id === "c" ? { data: read("shared.txt") } : { data: read(unit.id + ".txt") + read("shared.txt"), reads: [unit.id + ".txt", "shared.txt"] }),
    reach: () => undefined,
  },
}
`

describe("reads", () => {
  it("draw reports the files a drawing read, and check --changed reaches exactly the units that read a changed file", async () => {
    const dir = project({ "skiair.config.mjs": reading, "a.txt": "a", "b.txt": "b", "shared.txt": "s", "other.txt": "o" })
    const drawn = await run(dir, "draw", "a")
    expect(drawn.out).toContain("  reads a.txt, shared.txt")
    expect(JSON.parse((await run(dir, "draw", "a", "--json")).out)[0].reads).toEqual(["a.txt", "shared.txt"])
    await run(dir, "accept", "--all")
    commit(dir, "gold")

    writeFileSync(path.join(dir, "a.txt"), "A")
    const one = await run(dir, "check", "--changed", "--json")
    expect(JSON.parse(one.out).results.map((each: { unit: string }) => each.unit)).toEqual(["a", "c"])
    const text = await run(dir, "check", "--changed")
    expect(text.out).toContain("reads named 1 unit, reach named 1 more; 1 of them changed")

    writeFileSync(path.join(dir, "shared.txt"), "S")
    const shared = await run(dir, "check", "--changed", "--json")
    expect(JSON.parse(shared.out).results.map((each: { unit: string }) => each.unit)).toEqual(["a", "b", "c"])
  })

  it("still checks every unit reach names when a unit's reads leave out a file it read", async () => {
    const omitting = reading
      .replace('reads: [unit.id + ".txt", "shared.txt"]', 'reads: unit.id === "b" ? ["b.txt"] : [unit.id + ".txt", "shared.txt"]')
      .replace("reach: () => undefined", 'reach: (files) => (files.includes("shared.txt") ? ["a", "b", "c"] : [])')
    const dir = project({ "skiair.config.mjs": omitting, "a.txt": "a", "b.txt": "b", "shared.txt": "s" })
    await run(dir, "accept", "--all")
    commit(dir, "gold")
    writeFileSync(path.join(dir, "shared.txt"), "S")
    const result = await run(dir, "check", "--changed", "--json")
    expect(JSON.parse(result.out).results.map((each: { unit: string; status: string }) => `${each.unit} ${each.status}`)).toEqual(["a changed", "b changed", "c changed"])
  })

  it("reaches a unit whose read files changed since it was last drawn, even when they did not change since the base", async () => {
    const dir = project({ "skiair.config.mjs": reading, "a.txt": "a", "b.txt": "b", "shared.txt": "s" })
    await run(dir, "accept", "--all")
    commit(dir, "gold")
    writeFileSync(path.join(dir, "b.txt"), "B")
    commit(dir, "b moved")
    writeFileSync(path.join(dir, "a.txt"), "A")
    const result = await run(dir, "check", "--changed", "--json")
    expect(JSON.parse(result.out).results.map((each: { unit: string; status: string }) => `${each.unit} ${each.status}`)).toEqual(["a changed", "b changed", "c same"])
  })
})
