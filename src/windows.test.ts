import { execFile, spawn } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { exampleDir, git, node, project } from "./fixture.ts"
import type { Run } from "./fixture.ts"

const windows = process.platform === "win32"
const entry = JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "index.ts")).href)

const cli = (dir: string, prelude: string, ...args: string[]): Promise<Run> =>
  promisify(execFile)(
    process.execPath,
    ["--input-type=module", "-e", `${prelude}\nconst { runCli } = await import(${entry})\nprocess.exitCode = await runCli(process.argv.slice(1), { out: (line) => console.log(line), err: (line) => console.error(line) })`, ...args],
    { cwd: dir },
  ).then(
    ({ stdout, stderr }) => ({ code: 0, out: stdout.trimEnd(), err: stderr.trimEnd() }),
    (error: { code?: number; stdout?: string; stderr?: string }) => ({ code: error.code ?? -1, out: (error.stdout ?? "").trimEnd(), err: (error.stderr ?? "").trimEnd() }),
  )

const label = (dir: string, text: string): void => {
  const file = path.join(dir, "units", "button.json")
  writeFileSync(file, readFileSync(file, "utf8").replace(/"label": "[^"]*"/, `"label": "${text}"`))
}

const accepted = (): { dir: string; gold: string } => {
  const dir = project({ ".gitignore": ".skiair\n" }, exampleDir)
  expect(node(dir, "accept", "--all", "--by", "start").code).toBe(0)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "gold")
  return { dir, gold: path.join(dir, "skiair", "shapes", "button.gold.json") }
}

const leftBehind = (dir: string): string[] => [
  ...readdirSync(path.join(dir, "skiair", "shapes")).filter((name) => !name.endsWith(".json")),
  ...readdirSync(path.join(dir, ".skiair", "tmp")),
]

const stack = (text: string): boolean => /\n\s+at /.test(text)

const holdOpen = async (file: string, seconds: number, share: string): Promise<{ readonly ended: Promise<unknown> }> => {
  const held = spawn("powershell", ["-NoProfile", "-Command", `$ErrorActionPreference = 'Stop'; $f = [System.IO.File]::Open('${file.replaceAll("'", "''")}', 'Open', 'Read', '${share}'); Write-Output 'open'; Start-Sleep -Seconds ${String(seconds)}; $f.Close()`], {
    stdio: ["ignore", "pipe", "inherit"],
  })
  const ended = new Promise((done) => held.on("exit", done))
  await new Promise<void>((done) => held.stdout.on("data", (chunk: Buffer) => chunk.toString("utf8").includes("open") && done()))
  return { ended }
}

describe.runIf(windows)("a gold file another program holds open", () => {
  it("is replaced once the program lets it go within the retry window", async () => {
    const tries = await Promise.all(
      ["Read", "None"].map(async (share) => {
        const { dir, gold } = accepted()
        label(dir, `Held ${share}`)
        const { ended } = await holdOpen(gold, 6, share)
        const result = await cli(dir, "", "accept", "shapes/button", "--by", "after")
        await ended
        return { share, dir, gold, result }
      }),
    )
    for (const { share, dir, gold, result } of tries) {
      expect(result.code, `${share}: ${result.out} ${result.err}`).toBe(0)
      expect((JSON.parse(readFileSync(gold, "utf8")) as { looks: { light: { by: string } } }).looks.light.by, share).toBe("after")
      expect(leftBehind(dir), share).toEqual([])
    }
  }, 60_000)

  it("fails the unit loudly past the window, naming the file, and leaves the gold as it was", async () => {
    const tries = await Promise.all(
      ["Read", "None"].map(async (share) => {
        const { dir, gold } = accepted()
        label(dir, `Held ${share}`)
        const before = readFileSync(gold, "utf8")
        const { ended } = await holdOpen(gold, 30, share)
        const plain = await cli(dir, "", "accept", "shapes/button", "--by", "blocked")
        const json = await cli(dir, "", "accept", "shapes/button", "--by", "blocked", "--json")
        await ended
        return { share, dir, before, after: readFileSync(gold, "utf8"), plain, json }
      }),
    )
    for (const { share, dir, before, after, plain, json } of tries) {
      expect(plain.code, `${share}: ${plain.out} ${plain.err}`).toBe(1)
      expect(plain.out, share).not.toMatch(/^accepted/m)
      expect(plain.out, share).toContain("another program has skiair/shapes/button.gold.json open")
      expect(plain.out, share).toContain("run the command again")
      expect(plain.out, share).not.toContain("fix the gold file")
      expect(stack(plain.err) || stack(json.err), share).toBe(false)
      expect((JSON.parse(json.out) as { accepted: unknown[] }).accepted, share).toEqual([])
      expect(after, share).toBe(before)
      expect(leftBehind(dir), share).toEqual([])
    }
  }, 120_000)
})

describe.runIf(windows)("the first gold lock's self-check", () => {
  it("refuses in one line when a second open of a held lock is not refused, and leaves gold alone", async () => {
    const { dir, gold } = accepted()
    label(dir, "Self check")
    const before = readFileSync(gold, "utf8")
    const decoy = path.join(dir, "..", `${path.basename(dir)}-decoy`)
    writeFileSync(decoy, "decoy")
    const fake = `import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
const open = fs.openSync
fs.openSync = (file, flags, ...rest) => (flags === "r" && String(file).endsWith(".lock") ? open(${JSON.stringify(decoy)}, "r") : open(file, flags, ...rest))
syncBuiltinESMExports()`
    const plain = await cli(dir, fake, "accept", "shapes/button", "--by", "x")
    const json = await cli(dir, fake, "accept", "shapes/button", "--by", "x", "--json")
    expect(plain.code).toBe(1)
    expect(plain.out).toContain("could be opened a second time")
    expect(plain.out).not.toMatch(/^accepted/m)
    expect(stack(plain.err) || stack(json.err)).toBe(false)
    expect((JSON.parse(json.out) as { accepted: unknown[] }).accepted).toEqual([])
    expect(readFileSync(gold, "utf8")).toBe(before)
    expect(leftBehind(dir)).toEqual([])
    expect(git(dir, "status", "--porcelain").trim()).toBe("M units/button.json")
  })
})
