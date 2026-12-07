import { fork, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { BaseDrawn, BaseJob, BaseLoad, BaseReply, BaseWanted } from "./base-draw.ts"
import { cachedImage, keepImage } from "./cache.ts"
import { childArgv } from "./crew.ts"
import { defaultSeconds } from "./draw.ts"
import { realPath, shownPath } from "./files.ts"
import { SetupError, type Project } from "./config.ts"
import type { Digest } from "./digest.ts"
import { goldEntries, goldFile, goldOf, type Gold } from "./gold.ts"
import type { Result } from "./run.ts"
import { git, host, leftoverScratches, removeScratch } from "./scratch.ts"
import type { Unit } from "./types.ts"

export type BaseLook = { readonly digest: Digest; readonly image?: Uint8Array; readonly from: "gold" | "scratch" }

export type BaseSide = {
  readonly looks: ReadonlyMap<string, BaseLook>
  readonly errors: ReadonlyMap<string, string>
  readonly cached: number
  readonly drawn: number
  readonly problems: readonly string[]
}

export const lookKey = (unit: string, look: string, name: string | undefined): string => `${unit}\0${look}\0${name ?? ""}`

const goldAt = (project: Project, unit: Unit, sha: string): Gold | undefined => {
  const relative = path.relative(project.root, goldFile(project.root, project.config.adapter, unit))
  try {
    return JSON.parse(git(project.root, ["show", `${sha}:./${relative.split(path.sep).join("/")}`])) as Gold
  } catch {
    return undefined
  }
}

export const resolveBase = (root: string, ref: string): string => {
  try {
    return git(root, ["rev-parse", "--verify", `${ref}^{commit}`])
  } catch {
    throw new SetupError(`--base ${ref} is not a commit in this repository; pass --base <ref> that exists`)
  }
}

const childUrl = new URL(import.meta.url.endsWith(".ts") ? "./base-draw.ts" : "./base-draw.js", import.meta.url)

const execArgv = childArgv(process.execArgv)

type Drew = { readonly results: readonly BaseDrawn[]; readonly problems: readonly string[] }

export type BaseDraw = {
  readonly draw: (units: readonly Unit[], wanted: ReadonlySet<string>, warnings?: Set<string>) => Promise<Drew>
  readonly close: () => Promise<void>
}

const real = (file: string): string => path.join(realPath(path.dirname(file)), path.basename(file))

export const startBase = (project: Project, here: string, sha: string): BaseDraw => {
  const at = sha.slice(0, 12)
  const cannot = (why: unknown): Drew => ({ results: [], problems: [`could not draw the base at ${at} in a scratch checkout: ${why instanceof Error ? why.message.split("\n")[0] : String(why)}`] })
  let top: string
  let dir: string
  let child: ChildProcess
  try {
    top = git(project.root, ["rev-parse", "--show-toplevel"])
    for (const leftover of leftoverScratches(top)) removeScratch(top, leftover)
    dir = mkdtempSync(path.join(tmpdir(), `skiair-base-${host}-${String(process.pid)}-`))
    const job: BaseJob = { top: realPath(top), dir, sha, file: real(project.file), root: realPath(project.root), here }
    child = fork(childUrl, [JSON.stringify(job)], { cwd: dir, execArgv, serialization: "advanced", stdio: ["ignore", "inherit", "inherit", "ipc"], detached: process.platform === "win32" })
  } catch (error) {
    return { draw: async () => cannot(error), close: async () => undefined }
  }
  let reply: BaseReply | undefined
  const seconds = project.config.timeoutSeconds ?? defaultSeconds
  let loading: NodeJS.Timeout | undefined
  child.on("message", (message: BaseReply | BaseLoad) => {
    if ("loading" in message) {
      loading = setTimeout(() => {
        reply ??= { failed: `${shownPath(project.root, project.file)} did not finish loading at the base within timeoutSeconds, ${String(seconds)} s` }
        child.kill("SIGKILL")
      }, seconds * 1000)
    } else if ("loaded" in message) clearTimeout(loading)
    else reply = message
  })
  child.on("error", (error) => void (reply ??= { failed: error.message }))
  const exited = new Promise<void>((resolve) => child.on("exit", (code, signal) => {
    clearTimeout(loading)
    reply ??= { failed: `the base draw stopped (${signal ?? `exit code ${String(code)}`}) before it answered` }
    resolve()
  }))
  const close = async (): Promise<void> => {
    if (child.connected) child.disconnect()
    await exited
    if (existsSync(dir)) removeScratch(top, dir)
  }
  const draw = async (units: readonly Unit[], wanted: ReadonlySet<string>, warnings?: Set<string>): Promise<Drew> => {
    const asked: BaseWanted = { ids: units.map((unit) => unit.id), wanted: [...wanted] }
    if (child.connected) child.send(asked)
    await exited
    if (existsSync(dir)) removeScratch(top, dir)
    const got = reply as BaseReply
    if ("failed" in got) return cannot(got.failed)
    if ("problems" in got) return { results: [], problems: got.problems }
    for (const line of got.warnings) warnings?.add(`base ${at}: ${line}`)
    return { results: got.results, problems: got.results.filter((result) => result.status === "error").map((result) => `${result.unit} ${result.look} at ${at}: ${result.error ?? ""}`) }
  }
  return { draw, close }
}

export const goldsAt = (project: Project, sha: string, units: readonly Unit[]): Map<string, Gold | undefined> =>
  new Map(units.map((unit) => [unit.id, goldAt(project, unit, sha)] as const))

export const likelyDrawn = (project: Project, golds: ReadonlyMap<string, Gold | undefined>): boolean =>
  [...golds.values()].some((gold) => gold === undefined || goldEntries(gold).some((entry) => cachedImage(project.root, entry.gold.data) === undefined))

export const baseSide = async (project: Project, golds: ReadonlyMap<string, Gold | undefined>, scratch: () => BaseDraw, units: readonly Unit[], fresh: readonly Result[], warnings?: Set<string>): Promise<BaseSide> => {
  const looks = new Map<string, BaseLook>()
  const missing = new Set<string>()
  let cached = 0
  for (const result of fresh) {
    if (result.digest === undefined) continue
    const key = lookKey(result.unit.id, result.look, result.case)
    const gold = goldOf(golds.get(result.unit.id), { id: result.look, ...(result.case === undefined ? {} : { case: result.case }) })?.data
    if (gold === result.digest) {
      looks.set(key, { digest: gold, from: "gold" })
      continue
    }
    const image = gold === undefined ? undefined : cachedImage(project.root, gold)
    if (gold !== undefined && image !== undefined) {
      looks.set(key, { digest: gold, image, from: "gold" })
      cached++
    } else missing.add(key)
  }
  if (missing.size === 0) return { looks, errors: new Map(), cached, drawn: 0, problems: [] }
  const needed = units.filter((unit) => [...missing].some((key) => key.startsWith(`${unit.id}\0`)))
  const drew = await scratch().draw(needed, missing, warnings)
  let drawn = 0
  const errors = new Map<string, string>()
  for (const result of drew.results) {
    const key = lookKey(result.unit, result.look, result.case)
    if (result.status === "error" && missing.has(key)) errors.set(key, result.error ?? "")
    if (result.digest === undefined) continue
    if (!missing.has(key)) continue
    const digest = result.digest as Digest
    if (result.image !== undefined) keepImage(project.root, digest, result.image)
    looks.set(key, { digest, ...(result.image === undefined ? {} : { image: result.image }), from: "scratch" })
    drawn++
  }
  return { looks, errors, cached, drawn, problems: drew.problems.filter((problem) => !drew.results.some((result) => result.status === "error" && missing.has(lookKey(result.unit, result.look, result.case)) && problem.startsWith(`${result.unit} ${result.look} at `))) }
}
