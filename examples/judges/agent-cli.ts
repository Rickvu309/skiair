import { spawn } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Answers, Judge, Picks } from "skiair"

export type AgentCli = {
  readonly id: string
  readonly vendor: string
  readonly cli: "claude" | "codex" | "agy"
  readonly effort?: string
  readonly model: string
  readonly loop?: boolean
  readonly maxImages?: number
  readonly timeoutSeconds?: number
}

const ask =
  "You are a judge. Answer only from what you see in the images. Do not write or run code, and do not measure pixels with tools. Reply with only the JSON object the brief asks for, no other text."

const call = (command: string, args: readonly string[], cwd: string, seconds: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { cwd, timeout: seconds * 1000, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")))
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.on("error", reject)
    child.on("close", (code, signal) => {
      if (code === 0) resolve(stdout)
      else reject(new Error(`${command} stopped with ${signal ?? `code ${String(code)}`}: ${stderr.slice(-2000)}`))
    })
  })

const json = (text: string): unknown => {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start === -1 || end < start) throw new Error(`the model returned no JSON: ${text.slice(0, 300)}`)
  return JSON.parse(text.slice(start, end + 1)) as unknown
}

const viaClaude = async (spec: AgentCli, dir: string, brief: string): Promise<unknown> => {
  const prompt = `${ask}\n\nThe images are PNG files in ${path.join(dir, "images")}; read each one with the Read tool.\n\n${brief}`
  const out = await call(
    "claude",
    ["-p", prompt, "--model", spec.model, "--tools", "Read", "--allowedTools", "Read", "--add-dir", dir, "--output-format", "json", "--no-session-persistence"],
    dir,
    spec.timeoutSeconds ?? 900,
  )
  return json((JSON.parse(out) as { result?: string }).result ?? "")
}

const viaCodex = async (spec: AgentCli, dir: string, brief: string): Promise<unknown> => {
  const images = readdirSync(path.join(dir, "images")).sort()
  const scratch = mkdtempSync(path.join(tmpdir(), "skiair-codex-"))
  const last = path.join(scratch, "answer.txt")
  try {
    const prompt = `${ask}\n\nThe images are attached in this order: ${images.map((name) => name.replace(/\.png$/, "")).join(", ")}.\n\n${brief}`
    await call(
      "codex",
      ["exec", "-m", spec.model, "-s", "read-only", "--skip-git-repo-check", "-C", dir, "-o", last, ...images.flatMap((name) => ["-i", path.join(dir, "images", name)]), "--", prompt],
      dir,
      spec.timeoutSeconds ?? 900,
    )
    return json(readFileSync(last, "utf8"))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

const viaAgy = async (spec: AgentCli, dir: string, brief: string): Promise<unknown> => {
  const prompt = `${ask}\n\nThe images are PNG files in ${path.join(dir, "images")}; read each one.\n\n${brief}`
  const out = await call(
    "agy",
    ["-p", prompt, "--model", spec.model, ...(spec.effort === undefined ? [] : ["--effort", spec.effort]), "--add-dir", dir, "--output-format", "json", "--sandbox"],
    dir,
    spec.timeoutSeconds ?? 900,
  )
  const parsed = JSON.parse(out) as { status?: string; response?: string; error?: string }
  if (parsed.status !== "SUCCESS") throw new Error(`agy: ${parsed.error ?? parsed.status ?? "no status"}`)
  return json(parsed.response ?? "")
}

const through = { claude: viaClaude, codex: viaCodex, agy: viaAgy }

export const agentJudge = (spec: AgentCli): Judge => {
  return {
    id: spec.id,
    vendor: spec.vendor,
    ...(spec.loop === undefined ? {} : { loop: spec.loop }),
    ...(spec.maxImages === undefined ? {} : { maxImages: spec.maxImages }),
    run: async (batch) => (await through[spec.cli](spec, batch.dir, batch.brief)) as Answers,
    compare: async (batch) => (await through[spec.cli](spec, batch.dir, batch.brief)) as Picks,
  }
}
