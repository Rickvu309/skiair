import { mkdirSync, symlinkSync, writeFileSync, cpSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { git, node, project } from "./fixture.ts"

const png = path.join(import.meta.dirname, "png.ts")

const judges = `const judge = (id, vendor) => ({ id, vendor, run: async () => ({}),
  compare: async (batch) => Object.fromEntries(batch.pairs.map((pair) => [pair.pair, { pick: "left", evidence: id + " looked at " + pair.pair + " with care" }])) })
const judges = [judge("a", "v1"), judge("b", "v2")]`

const paint = `import { encodePng } from ${JSON.stringify(pathToFileURL(png).href)}
const png = (c) => { const rgba = new Uint8Array(4 * 4 * 4); for (let i = 0; i < 16; i++) rgba.set([...c, 255], i * 4); return encodePng({ width: 4, height: 4, rgba }) }`

type Row = { unit: string; look: string; verdict: string; note?: string }
type Report = { looks: Row[]; base: { drawn: number; problems: string[] } }

const commit = (dir: string, what: string): void => {
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", what)
}

describe("compare's two sides", { timeout: 60_000 }, () => {
  it("fails, naming the look and the error, when the new side's draw throws", () => {
    const dir = project({
      ".gitignore": ".skiair\n",
      "mode.txt": "ok",
      "skiair.config.mjs": `import { readFileSync } from "node:fs"
${paint}
${judges}
const mode = () => readFileSync(new URL("mode.txt", import.meta.url), "utf8").trim()
export default { plants: [], judges, adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }],
  draw: () => { if (mode() === "throw") throw new Error("broken draw"); const c = mode() === "ok" ? [20, 20, 20] : [200, 20, 20]; return { data: { c }, image: async () => png(c) } } } }
`,
    })
    writeFileSync(path.join(dir, "mode.txt"), "throw")
    const plain = node(dir, "compare", "u", "--seed", "1")
    expect(plain.code, plain.out).toBe(1)
    expect(plain.out).toMatch(/u\s+a\s+error\s+.*broken draw/)
    const json = node(dir, "compare", "u", "--seed", "1", "--json")
    expect(json.code).toBe(1)
    const report = JSON.parse(json.out) as Report
    expect(report.looks).toEqual([expect.objectContaining({ unit: "u", look: "a", verdict: "error", note: expect.stringContaining("broken draw") })])
  })

  it("fails, naming the look and the error, when the base side's draw throws", () => {
    const dir = project({
      ".gitignore": ".skiair\n",
      "mode.txt": "throw",
      "skiair.config.mjs": `import { readFileSync } from "node:fs"
${paint}
${judges}
const mode = () => readFileSync(new URL("mode.txt", import.meta.url), "utf8").trim()
export default { plants: [], judges, adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }, { id: "b" }],
  draw: (unit, look) => { if (mode() === "throw" && look.id === "a") throw new Error("old broken draw"); const c = mode() === "ok" ? [20, 20, 20] : [200, 20, 20]; return { data: { c }, image: async () => png(c) } } } }
`,
    })
    writeFileSync(path.join(dir, "mode.txt"), "ok")
    const json = node(dir, "compare", "u", "--seed", "1", "--json")
    expect(json.code).toBe(1)
    const report = JSON.parse(json.out) as Report
    expect(report.looks.find((row) => row.look === "a")).toEqual(expect.objectContaining({ verdict: "error", note: expect.stringContaining("old broken draw") }))
  })

  it("draws the base with the scratch checkout as its folder, whether the adapter reads by a relative path, process.cwd() or import.meta.url", () => {
    const dir = project({
      ".gitignore": ".skiair\n",
      "unit.json": '{"c":[20,20,20]}',
      "skiair.config.mjs": `import { readFileSync } from "node:fs"
import path from "node:path"
${paint}
${judges}
const read = { relative: () => readFileSync("unit.json", "utf8"), cwd: () => readFileSync(path.join(process.cwd(), "unit.json"), "utf8"), url: () => readFileSync(new URL("unit.json", import.meta.url), "utf8") }
export default { plants: [], judges, adapter: { units: () => [{ id: "u" }], looks: () => Object.keys(read).map((id) => ({ id })),
  draw: (unit, look) => { const c = JSON.parse(read[look.id]()).c; return { data: { c }, image: async () => png(c) } } } }
`,
    })
    const base = git(dir, "rev-parse", "HEAD").trim()
    writeFileSync(path.join(dir, "unit.json"), '{"c":[220,20,20]}')
    commit(dir, "head")
    const json = node(dir, "compare", "u", "--base", base, "--seed", "1", "--json")
    const report = JSON.parse(json.out) as Report
    expect(report.base.drawn, json.out).toBe(3)
    for (const row of report.looks) expect(row.verdict, `${row.look}: ${row.note ?? ""}`).not.toBe("same")
  })

  it("draws the base commit's config when the project is named through a symlink", () => {
    const dir = project({
      ".gitignore": ".skiair\n",
      "unit.json": '{"c":[20,20,20]}',
      "skiair.config.mjs": `import { readFileSync } from "node:fs"
${paint}
${judges}
export default { plants: [], judges, adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }],
  draw: () => { const c = JSON.parse(readFileSync(new URL("unit.json", import.meta.url), "utf8")).c; return { data: { c }, image: async () => png(c) } } } }
`,
    })
    writeFileSync(path.join(dir, "unit.json"), '{"c":[220,20,20]}')
    const link = `${dir}-link`
    symlinkSync(dir, link)
    for (const args of [["--config", path.join(link, "skiair.config.mjs")], ["--root", link]]) {
      const json = node(tmpdir(), "compare", "u", "--seed", "1", "--json", ...args)
      const report = JSON.parse(json.out) as Report
      expect(report.base.drawn, `${args.join(" ")}: ${json.out}`).toBe(1)
      expect(report.looks[0]?.verdict, args.join(" ")).not.toBe("same")
    }
  })

  it("refuses, naming the package, a workspace package installed as a copy rather than a link", () => {
    const dir = project({
      ".gitignore": ".skiair\nnode_modules\n",
      "package.json": '{"name":"root","private":true,"workspaces":["packages/*"]}',
      "packages/paint/package.json": '{"name":"@acme/paint","type":"module","main":"index.mjs"}',
      "packages/paint/index.mjs": "export const color = [20, 20, 20]\n",
      "skiair.config.mjs": `import { color } from "@acme/paint"
${paint}
${judges}
export default { plants: [], judges, adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }], draw: () => ({ data: { color }, image: async () => png(color) }) } }
`,
    })
    const base = git(dir, "rev-parse", "HEAD").trim()
    writeFileSync(path.join(dir, "packages/paint/index.mjs"), "export const color = [220, 20, 20]\n")
    commit(dir, "head")
    mkdirSync(path.join(dir, "node_modules", "@acme"), { recursive: true })
    cpSync(path.join(dir, "packages", "paint"), path.join(dir, "node_modules", "@acme", "paint"), { recursive: true })
    const copied = node(dir, "compare", "u", "--base", base, "--seed", "1")
    expect(copied.code, copied.out).toBe(1)
    expect(copied.out).toContain("node_modules/@acme/paint")
    expect(copied.out).not.toMatch(/\bsame\b.*equal data/)
    const json = node(dir, "compare", "u", "--base", base, "--seed", "1", "--json")
    expect(json.code).toBe(1)
    expect(JSON.stringify(JSON.parse(json.out))).toContain("node_modules/@acme/paint")
  })

  it("draws a linked workspace package from the base commit", () => {
    const dir = project({
      ".gitignore": ".skiair\nnode_modules\n",
      "package.json": '{"name":"root","private":true,"workspaces":["packages/*"]}',
      "packages/paint/package.json": '{"name":"@acme/paint","type":"module","main":"index.mjs"}',
      "packages/paint/index.mjs": "export const color = [20, 20, 20]\n",
      "skiair.config.mjs": `import { color } from "@acme/paint"
${paint}
${judges}
export default { plants: [], judges, adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }], draw: () => ({ data: { color }, image: async () => png(color) }) } }
`,
    })
    const base = git(dir, "rev-parse", "HEAD").trim()
    writeFileSync(path.join(dir, "packages/paint/index.mjs"), "export const color = [220, 20, 20]\n")
    commit(dir, "head")
    mkdirSync(path.join(dir, "node_modules", "@acme"), { recursive: true })
    symlinkSync("../../packages/paint", path.join(dir, "node_modules", "@acme", "paint"))
    const json = node(dir, "compare", "u", "--base", base, "--seed", "1", "--json")
    const report = JSON.parse(json.out) as Report
    expect(report.looks[0]?.verdict, json.out).not.toBe("same")
  })
})
