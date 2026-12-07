import { execFileSync } from "node:child_process"
import path from "node:path"
import { SetupError, type Project } from "./config.ts"
import { realPath } from "./files.ts"
import { goldFile } from "./gold.ts"
import type { Unit } from "./types.ts"

const isGlob = (pattern: string): boolean => /[*?[\]{}]/.test(pattern)

export const matches = (pattern: string, id: string): boolean =>
  pattern === id || (isGlob(pattern) && path.posix.matchesGlob(id, pattern))

export const selectUnits = (units: readonly Unit[], patterns: readonly string[]): Unit[] => {
  if (patterns.length === 0) return [...units]
  const ids = new Set(units.map((unit) => unit.id))
  const picks = (pattern: string, id: string): boolean => (ids.has(pattern) ? pattern === id : matches(pattern, id))
  const unmatched = patterns.filter((pattern) => !units.some((unit) => picks(pattern, unit.id)))
  if (unmatched.length > 0) throw new SetupError(`no unit matches ${unmatched.join(", ")}; run \`skiair list\` to see the units`)
  return units.filter((unit) => patterns.some((pattern) => picks(pattern, unit.id)))
}

const git = (cwd: string, args: readonly string[]): string | undefined => {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 })
  } catch {
    return undefined
  }
}

const names = (output: string | undefined): string[] => (output ?? "").split("\0").filter((name) => name !== "")

export type Changes = { readonly top: string; readonly files: string[] }

export const changedFiles = (root: string, base: string, command = "check"): Changes => {
  const top = git(root, ["rev-parse", "--show-toplevel"])?.trim()
  if (top === undefined) throw new SetupError(`${command} --changed compares with git, and ${root} is not in a git repository`)
  if (git(top, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]) === undefined) {
    throw new SetupError(`--base ${base} is not a commit in this repository; pass --base <ref> that is`)
  }
  const from = base === "HEAD" ? "HEAD" : git(top, ["merge-base", base, "HEAD"])?.trim()
  if (from === undefined) throw new SetupError(`--base ${base} shares no history with HEAD; pass --base <ref> that does`)
  const tracked = git(top, ["diff", "--name-only", "--no-renames", "-z", from])
  const untracked = git(top, ["ls-files", "--others", "--exclude-standard", "-z"])
  if (tracked === undefined || untracked === undefined) throw new SetupError(`git could not list the files changed since ${base} in ${top}`)
  const cache = `${path.relative(realPath(top), realPath(root)).split(path.sep).filter(Boolean).concat(".skiair").join("/")}/`
  return { top, files: [...new Set([...names(tracked), ...names(untracked)])].filter((file) => !file.startsWith(cache)).sort() }
}

export type Scope = {
  readonly files: readonly string[]
  readonly units: Unit[]
  readonly named: readonly string[] | undefined
  readonly gold?: number
  readonly note?: string
}

const described = (value: unknown): string =>
  value === null ? "null" : typeof value === "string" ? "a string" : typeof value === "object" ? "an object" : String(value)

const reachOf = async (project: Project, all: readonly Unit[], files: readonly string[]): Promise<{ ids?: string[]; note?: string }> => {
  const { reach } = project.config.adapter
  if (reach === undefined) return { note: "the adapter has no reach, so every unit was checked" }
  let answer: unknown
  try {
    answer = await reach(files)
  } catch (error) {
    return { note: `reach failed: ${error instanceof Error ? error.message : String(error)}; every unit was checked` }
  }
  if (answer === undefined) return { note: "reach gave no list for these files, so every unit was checked" }
  if (!Array.isArray(answer) || answer.some((id) => typeof id !== "string")) {
    return { note: `reach returned ${Array.isArray(answer) ? "a list that is not all unit ids" : described(answer)}, not a list of unit ids, so every unit was checked` }
  }
  const known = new Set(all.map((unit) => unit.id))
  const unknown = (answer as string[]).filter((id) => !known.has(id))
  if (unknown.length > 0) {
    return { note: `reach named ${unknown.join(", ")}, which ${unknown.length === 1 ? "is no unit" : "are no units"}, so every unit was checked` }
  }
  return { ids: answer as string[] }
}

export const changedScope = async (project: Project, all: readonly Unit[], chosen: readonly Unit[], base: string, command?: string): Promise<Scope> => {
  const { top, files } = changedFiles(project.root, base, command)
  if (files.length === 0) return { files, units: [], named: [] }
  const reached = await reachOf(project, all, files)
  if (reached.ids === undefined) return { files, units: [...chosen], named: undefined, ...(reached.note === undefined ? {} : { note: reached.note }) }
  const real = realPath(project.root)
  const repository = realPath(top)
  const changed = new Set(files)
  const touched = (unit: Unit): boolean =>
    changed.has(path.relative(repository, path.join(real, path.relative(project.root, goldFile(project.root, project.config.adapter, unit)))).split(path.sep).join("/"))
  const ids = new Set(reached.ids)
  const units = chosen.filter((unit) => ids.has(unit.id) || touched(unit))
  return { files, units, named: reached.ids, gold: units.filter((unit) => !ids.has(unit.id)).length }
}
