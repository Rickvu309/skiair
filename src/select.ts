import { execFileSync } from "node:child_process"
import path from "node:path"
import { SetupError, type Project } from "./config.ts"
import { realPath } from "./files.ts"
import { goldFile } from "./gold.ts"
import { readsOf, staleReads } from "./reads.ts"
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

export const changedInCheckout = (root: string): boolean => {
  const top = git(root, ["rev-parse", "--show-toplevel"])?.trim()
  const status = top === undefined ? undefined : git(top, ["status", "--porcelain", "-z", "--untracked-files=normal"])
  if (top === undefined || status === undefined) return false
  const cache = `${path.relative(realPath(top), realPath(root)).split(path.sep).filter(Boolean).concat(".skiair").join("/")}/`
  return names(status).some((entry) => !entry.slice(3).startsWith(cache) && /^.. /.test(entry))
}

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
  readonly read?: number
  readonly note?: string
}

const described = (value: unknown): string =>
  value === null ? "null" : typeof value === "string" ? "a string" : typeof value === "object" ? "an object" : String(value)

type Reached = { readonly ids?: string[]; readonly note?: string }

const reachOf = async (project: Project, all: readonly Unit[], files: readonly string[], whom: string): Promise<Reached> => {
  const { reach } = project.config.adapter
  if (reach === undefined) return { note: `the adapter has no reach, so every ${whom} was checked` }
  let answer: unknown
  try {
    answer = await reach(files)
  } catch (error) {
    return { note: `reach failed: ${error instanceof Error ? error.message : String(error)}; every ${whom} was checked` }
  }
  if (answer === undefined) return { note: `reach gave no list for these files, so every ${whom} was checked` }
  if (!Array.isArray(answer) || answer.some((id) => typeof id !== "string")) {
    return { note: `reach returned ${Array.isArray(answer) ? "a list that is not all unit ids" : described(answer)}, not a list of unit ids, so every ${whom} was checked` }
  }
  const known = new Set(all.map((unit) => unit.id))
  const unknown = (answer as string[]).filter((id) => !known.has(id))
  if (unknown.length > 0) {
    return { note: `reach named ${unknown.join(", ")}, which ${unknown.length === 1 ? "is no unit" : "are no units"}, so every ${whom} was checked` }
  }
  return { ids: answer as string[] }
}

const namesUnit = (reached: Reached | undefined, unit: Unit): boolean => reached !== undefined && (reached.ids === undefined || reached.ids.includes(unit.id))

export const changedScope = async (project: Project, all: readonly Unit[], chosen: readonly Unit[], base: string, command?: string): Promise<Scope> => {
  const { top, files } = changedFiles(project.root, base, command)
  if (files.length === 0) return { files, units: [], named: [] }
  const real = realPath(project.root)
  const repository = realPath(top)
  const inRepository = (file: string): string => path.relative(repository, path.join(real, path.relative(project.root, path.resolve(project.root, file)))).split(path.sep).join("/")
  const changed = new Set(files)
  const touched = (unit: Unit): boolean => changed.has(inRepository(goldFile(project.root, project.config.adapter, unit)))
  const records = new Map(chosen.flatMap((unit) => {
    const record = readsOf(project.root, unit.id)
    return record === undefined ? [] : [[unit.id, record] as const]
  }))
  if (records.size === 0) {
    const reached = await reachOf(project, all, files, "unit")
    if (reached.ids === undefined) return { files, units: [...chosen], named: undefined, ...(reached.note === undefined ? {} : { note: reached.note }) }
    const ids = new Set(reached.ids)
    const units = chosen.filter((unit) => ids.has(unit.id) || touched(unit))
    return { files, units, named: reached.ids, gold: units.filter((unit) => !ids.has(unit.id)).length }
  }
  const seen = new Map<string, string>()
  const readers = new Set<string>()
  const recorded = new Set<string>()
  for (const [id, record] of records) {
    const mine = record.files.map(inRepository)
    for (const file of mine) recorded.add(file)
    if (mine.some((file) => changed.has(file)) || staleReads(project.root, record, seen)) readers.add(id)
  }
  const whole = await reachOf(project, all, files, "unit with no reads")
  if (whole.ids !== undefined) {
    const ids = new Set(whole.ids)
    const units = chosen.filter((unit) => readers.has(unit.id) || ids.has(unit.id) || touched(unit))
    return { files, units, named: whole.ids, read: units.filter((unit) => readers.has(unit.id)).length, gold: units.filter((unit) => !readers.has(unit.id) && !ids.has(unit.id)).length }
  }
  const unrecorded = files.filter((file) => !recorded.has(file))
  const bare = chosen.filter((unit) => !records.has(unit.id))
  const forBare = bare.length === 0 ? undefined : whole
  const forRest = unrecorded.length === 0 ? undefined : await reachOf(project, all, unrecorded, "unit")
  const byReach = (unit: Unit): boolean => namesUnit(records.has(unit.id) ? forRest : forBare, unit)
  const units = chosen.filter((unit) => readers.has(unit.id) || byReach(unit) || touched(unit))
  const notes = [forBare?.note, forRest?.note].filter((note) => note !== undefined)
  const answered = [forBare, forRest].filter((each) => each !== undefined)
  return {
    files,
    units,
    named: answered.some((each) => each.ids === undefined) ? undefined : [...new Set(answered.flatMap((each) => each.ids ?? []))],
    read: units.filter((unit) => readers.has(unit.id)).length,
    gold: units.filter((unit) => !readers.has(unit.id) && !byReach(unit)).length,
    ...(notes.length === 0 ? {} : { note: notes.join("; ") }),
  }
}
