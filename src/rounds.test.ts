import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { project, run } from "./fixture.ts"

const png = JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "png.ts")).href)

const config = `import { appendFileSync, readFileSync } from "node:fs"
import { encodePng } from ${png}
const here = import.meta.dirname
const read = (name) => readFileSync(here + "/" + name, "utf8").trim()
const png = (v) => { const rgba = new Uint8Array(4 * 4 * 4); for (let i = 0; i < 16; i++) rgba.set([v, 20, 20, 255], i * 4); return encodePng({ width: 4, height: 4, rgba }) }
const judge = (id, vendor, extra = {}) => ({ id, vendor, ...extra, run: async (batch) => {
  appendFileSync(here + "/calls.jsonl", JSON.stringify({ judge: id, asks: batch.asks.map((ask) => ask.image + " " + ask.rule) }) + "\\n")
  await new Promise((resolve) => setTimeout(resolve, 300))
  if (read("mode.txt") === "throw" && id === "loop") throw new Error("model down")
  const out = {}
  for (const ask of batch.asks) (out[ask.image] ??= {})[ask.rule] = { answer: "yes", evidence: id + " sees " + ask.rule + " fine on " + ask.image }
  return out
} })
export default {
  heldShare: 0,
  judges: [judge("loop", "v1", { loop: true }), judge("g2", "v2"), judge("g3", "v3")],
  adapter: {
    units: () => [{ id: "u" }],
    looks: () => [{ id: "a" }],
    draw: () => { const v = Number(read("color.txt")); return { data: { v }, image: async () => (read("mode.txt") === "jpeg" ? new Uint8Array([0xff, 0xd8, 0xff, 0xe0, v]) : png(v)) } },
    card: () => ({ job: "A swatch", rules: [{ id: "r1", rule: "Is it good?" }, { id: "r2", rule: "Is it neat?" }], measures: [] }),
  },
}
`

const setup = (mode: string): string => project({ "skiair.config.mjs": config, "mode.txt": mode, "color.txt": "20", ".gitignore": ".skiair\n" })

const set = (dir: string, file: string, text: string): void => writeFileSync(path.join(dir, file), text)

const calls = (dir: string): string[] => {
  const file = path.join(dir, "calls.jsonl")
  if (!existsSync(file)) return []
  const lines = readFileSync(file, "utf8").split("\n").filter((line) => line !== "")
  writeFileSync(file, "")
  return lines.map((line) => (JSON.parse(line) as { judge: string }).judge)
}

const round = (dir: string): number => {
  const file = path.join(dir, "skiair", "u.answers.json")
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { round: number }).round : 0
}

const entry = pathToFileURL(path.join(import.meta.dirname, "index.ts")).href

const spawned = (cwd: string, ...args: string[]): Promise<{ code: number; out: string }> =>
  new Promise((resolve) => {
    const script = `import { runCli } from ${JSON.stringify(entry)}
process.exitCode = await runCli(process.argv.slice(1), { out: (line) => console.log(line), err: (line) => console.error(line) })`
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, ...args], { cwd })
    let out = ""
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()))
    child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()))
    child.on("exit", (code) => resolve({ code: code ?? -1, out }))
  })

describe("a judge round", { timeout: 60_000 }, () => {
  it("is not spent when a setup error comes before any judge is called", async () => {
    const dir = setup("jpeg")
    for (const command of ["eval", "eval", "accept", "eval", "accept"]) {
      const result = await run(dir, command, "u")
      expect(result.code, `${command}: ${result.out} ${result.err}`).toBe(2)
      expect(result.err, command).toContain("does not return a PNG")
    }
    expect(calls(dir)).toEqual([])
    expect(round(dir)).toBe(0)
    set(dir, "mode.txt", "ok")
    set(dir, "color.txt", "21")
    const fixed = await run(dir, "eval", "u")
    expect(fixed.out, fixed.err).toContain("u: judge round 1 of 3")
  })

  it("is spent when a judge throws, and says so", async () => {
    const dir = setup("throw")
    const result = await run(dir, "eval", "u")
    expect(result.code).toBe(1)
    expect(result.out).toContain("the judge threw: model down")
    expect(result.out).toContain("this judge round still counts")
    expect(result.out).toContain("u: judge round 1 of 3")
    expect(round(dir)).toBe(1)
  })

  it("is spent once by two evals of one unit at once, which ask each question once", async () => {
    const dir = setup("ok")
    const both = await Promise.all([spawned(dir, "eval", "u"), spawned(dir, "eval", "u")])
    for (const each of both) expect(each.code, each.out).not.toBe(2)
    expect(calls(dir)).toEqual(["loop"])
    expect(round(dir)).toBe(1)
    expect(both.map((each) => each.out).join("\n")).toContain("every answer was already stored; no judge was asked")
  })
})
