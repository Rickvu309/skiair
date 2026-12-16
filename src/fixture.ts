import { execFileSync, spawnSync } from "node:child_process"
import { pathToFileURL } from "node:url"
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { onTestFinished } from "vitest"
import { runCli } from "./cli.ts"

export const exampleDir = path.join(import.meta.dirname, "..", "examples", "shapes")

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" })

export const project = (files: Readonly<Record<string, string>> = {}, from?: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "skiair-"))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const leftovers = new Set(["skiair", ".skiair", "out", "node_modules"])
  if (from !== undefined) cpSync(from, dir, { recursive: true, filter: (file) => path.dirname(file) !== from || !leftovers.has(path.basename(file)) })
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), text)
  }
  git(dir, "init", "-q", "-b", "main")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}

export type Run = { readonly code: number; readonly out: string; readonly err: string }

export const run = async (cwd: string, ...args: string[]): Promise<Run> => {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli(args, { out: (line) => out.push(line), err: (line) => err.push(line) }, {
    cwd,
    now: () => new Date("2026-12-07T09:00:00Z"),
  })
  return { code, out: out.join("\n"), err: err.join("\n") }
}

const entry = pathToFileURL(path.join(import.meta.dirname, "index.ts")).href

export const node = (cwd: string, ...args: string[]): Run => {
  const script = `import { runCli } from ${JSON.stringify(entry)}
process.exitCode = await runCli(process.argv.slice(1), { out: (line) => console.log(line), err: (line) => console.error(line) })`
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, ...args], { cwd, encoding: "utf8" })
  return { code: result.status ?? -1, out: result.stdout.trimEnd(), err: result.stderr.trimEnd() }
}
