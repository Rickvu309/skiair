import { availableParallelism } from "node:os"
import { defaultCacheMegabytes, pruneCache } from "./cache.ts"
import { SetupError, type Project } from "./config.ts"
import { startCrew, type Crew } from "./crew.ts"
import type { Digest } from "./digest.ts"
import { message, type Drawn, type Task, type Want } from "./draw.ts"
import { keepReads } from "./reads.ts"
import { goldEntries, goldFile, goldOf, LockError, readGold, sameFindings, type Gold, type GoldLook } from "./gold.ts"
import type { Finding, Look, Measures, Places, Unit } from "./types.ts"

export type Status = "same" | "changed" | "new" | "gone" | "card" | "error"

export type Result = {
  readonly unit: Unit
  readonly look: string
  readonly case?: string
  readonly status: Status
  readonly digest?: Digest
  readonly gold?: Digest
  readonly goldFindings?: readonly Finding[]
  readonly data?: unknown
  readonly image?: Uint8Array
  readonly measures?: Measures
  readonly reads?: readonly string[]
  readonly checked?: readonly string[]
  readonly places?: Places
  readonly findings: readonly Finding[]
  readonly error?: string
  readonly fault?: "gold" | "lock"
}

export type Sheet = { readonly unit: Unit; readonly file: string; readonly gold: Gold | undefined; readonly results: readonly Result[] }

export type Only = { readonly look?: string; readonly case?: string }

export type DrawOptions = {
  readonly only?: Only
  readonly pick?: (unit: Unit, look: Look) => boolean
  readonly want: Want
  readonly wantOf?: (unit: Unit) => Want
  readonly jobs?: number
  readonly crew?: Crew
  readonly warn?: (line: string) => void
}

export const defaultJobs = (drawings: number): number => Math.max(1, Math.min(availableParallelism(), 12, Math.ceil(drawings / 16)))

const drawAll = async (project: Project, tasks: readonly Task[], jobs: number, crew: Crew | undefined): Promise<Drawn[]> => {
  if (tasks.length === 0) return []
  const size = Math.max(1, Math.min(jobs, tasks.length, availableParallelism()))
  const own = crew ?? startCrew(project, size)
  try {
    return await own.run(tasks, size, project.config.timeoutSeconds)
  } finally {
    if (crew === undefined) await own.close()
  }
}

const caseOf = (look: Look): { case?: string } => (look.case === undefined ? {} : { case: look.case })

const resultOf = (task: Task, drawn: Drawn, held: GoldLook | undefined): Result => {
  const base = {
    unit: task.unit,
    look: task.look.id,
    ...caseOf(task.look),
    ...(task.gold === undefined ? {} : { gold: task.gold }),
    ...(held?.findings === undefined ? {} : { goldFindings: held.findings }),
  }
  if ("error" in drawn) return { ...base, status: "error", findings: [], error: drawn.error }
  const status = task.gold === undefined ? "new" : task.gold === drawn.digest && sameFindings(held?.findings, drawn.findings) ? "same" : "changed"
  return {
    ...base,
    status,
    digest: drawn.digest,
    findings: drawn.findings,
    ...(drawn.text === undefined ? {} : { data: JSON.parse(drawn.text) as unknown }),
    ...(drawn.image === undefined ? {} : { image: drawn.image }),
    ...(drawn.measures === undefined ? {} : { measures: drawn.measures }),
    ...(drawn.reads === undefined ? {} : { reads: drawn.reads }),
    ...(drawn.checked === undefined ? {} : { checked: drawn.checked }),
    ...(drawn.places === undefined ? {} : { places: drawn.places }),
  }
}

const matches = (look: Look, only: Only | undefined): boolean =>
  (only?.look === undefined || look.id === only.look) && (only?.case === undefined || look.case === only.case)

export const checkedLooks = (unit: Unit, looks: readonly Look[]): readonly Look[] => {
  for (const look of looks) {
    if (typeof look?.id !== "string" || look.id === "") {
      throw new SetupError(`looks() of unit ${unit.id} gives a look whose id is ${JSON.stringify(look?.id) ?? "missing"}; a look's id is text that is not empty`)
    }
    if (look.case !== undefined && typeof look.case !== "string") {
      throw new SetupError(`looks() of unit ${unit.id} gives look ${look.id} the case ${JSON.stringify(look.case) ?? String(look.case)}; a case is text, or left out`)
    }
  }
  return looks
}

const sameLook = (a: Look, b: Look): boolean => a.id === b.id && a.case === b.case

const unmatched = (only: Only, units: readonly Unit[], looks: readonly Look[]): string => {
  const flags = [only.look === undefined ? "" : `--look ${only.look}`, only.case === undefined ? "" : `--case ${only.case}`].filter(Boolean).join(" ")
  const names = units.length <= 3 ? units.map((unit) => unit.id).join(", ") : `the ${String(units.length)} units chosen`
  const its = units.length === 1 ? "its" : "their"
  const ids = [...new Set(looks.map((look) => look.id))]
  const cases = [...new Set(looks.flatMap((look) => (look.case === undefined ? [] : [look.case])))]
  return `no drawing of ${names} matches ${flags}; ${its} looks are ${ids.join(", ") || "none"}${cases.length === 0 ? "" : ` and ${its} cases ${cases.join(", ")}`}`
}

const sampled = <T>(items: readonly T[], most: number): T[] =>
  items.length <= most ? [...items] : Array.from({ length: most }, (_, index) => items[Math.floor((index * (items.length - 1)) / (most - 1))] as T)

export const drawUnits = async (project: Project, units: readonly Unit[], options: DrawOptions): Promise<Sheet[]> => {
  const { adapter } = project.config
  const tasks: Task[] = []
  const held: (GoldLook | undefined)[] = []
  const every: Look[] = []
  const sheets: (Omit<Sheet, "results"> & { looks: readonly Look[]; failed?: string; fault?: "gold" | "lock" })[] = []
  for (const unit of units) {
    const file = goldFile(project.root, adapter, unit)
    let all: readonly Look[]
    try {
      all = adapter.looks(unit)
    } catch (error) {
      sheets.push({ unit, file, gold: undefined, looks: [], failed: `looks() failed: ${message(error)}` })
      continue
    }
    checkedLooks(unit, all)
    try {
      const gold = readGold(file, unit.id, project.root)
      const looks = all.filter((look) => matches(look, options.only) && (options.pick?.(unit, look) ?? true))
      every.push(...all)
      for (const look of looks) {
        const entry = goldOf(gold, look)
        const accepted = entry?.data
        held.push(entry)
        tasks.push({ unit, look, want: options.wantOf?.(unit) ?? options.want, ...(accepted === undefined ? {} : { gold: accepted }) })
      }
      sheets.push({ unit, file, gold, looks })
    } catch (error) {
      sheets.push({ unit, file, gold: undefined, looks: [], failed: message(error), fault: error instanceof LockError ? "lock" : "gold" })
    }
  }
  const narrowed = options.only?.look !== undefined || options.only?.case !== undefined
  const filtered = narrowed || options.pick !== undefined
  const drawing = sheets.filter((sheet) => sheet.failed === undefined)
  if (narrowed && options.pick === undefined && tasks.length === 0 && drawing.length > 0) {
    throw new SetupError(unmatched(options.only ?? {}, drawing.map((sheet) => sheet.unit), every))
  }
  const jobs = options.jobs ?? project.config.jobs ?? defaultJobs(tasks.length)
  const since = Date.now()
  const drawn = await drawAll(project, tasks, jobs, options.crew)
  const results = tasks.map((task, index) => resultOf(task, drawn[index] as Drawn, held[index]))
  const warned = new Set<string>()
  const warn = (line: string): void => {
    if (warned.has(line)) return
    warned.add(line)
    options.warn?.(line)
  }
  for (const each of drawn) if ("warning" in each && each.warning !== undefined) warn(each.warning)
  const moved = results.filter((result) => result.status === "changed" || result.status === "new")
  const again = sampled(moved, 3)
  if (again.length > 0) {
    const twice = await drawAll(
      project,
      again.map((result) => tasks[results.indexOf(result)] as Task).map((task) => ({ ...task, want: { data: false, images: "none" } })),
      jobs,
      options.crew,
    )
    twice.forEach((second, index) => {
      const first = again[index] as Result
      if ("digest" in second && second.digest !== first.digest) {
        const look = first.case === undefined ? first.look : `${first.look} ${first.case}`
        warn(`two draws of ${first.unit.id} ${look} differ, so its draw is not deterministic: every answer about it is noise until draw depends only on the unit and the look`)
      }
    })
  }
  if (drawn.some((each) => "wrote" in each && each.wrote)) {
    const needed = new Set(results.flatMap((result) => (result.status === "changed" && result.gold !== undefined ? [result.gold, result.digest as Digest] : [])))
    pruneCache(project.root, project.config.cacheMegabytes ?? defaultCacheMegabytes, needed, warn)
  }
  const byUnit = Map.groupBy(results, (result) => result.unit)
  if (!filtered) {
    for (const sheet of sheets) {
      const mine = byUnit.get(sheet.unit) ?? []
      if (sheet.failed !== undefined || mine.length === 0 || mine.some((result) => result.status === "error")) continue
      const files = mine.every((result) => result.reads !== undefined) ? mine.flatMap((result) => result.reads ?? []) : undefined
      keepReads(project.root, sheet.unit.id, files, since, warn)
    }
  }
  return sheets.map(({ looks, failed, fault, ...sheet }): Sheet => {
    if (failed !== undefined) {
      return { ...sheet, results: [{ unit: sheet.unit, look: "*", status: "error", findings: [], error: failed, ...(fault === undefined ? {} : { fault }) }] }
    }
    const gone: Result[] = filtered
      ? []
      : goldEntries(sheet.gold)
          .filter((entry) => !looks.some((look) => sameLook(look, entry.look)))
          .map((entry) => ({ unit: sheet.unit, look: entry.look.id, ...caseOf(entry.look), status: "gone", gold: entry.gold.data, findings: [] }))
    return { ...sheet, results: [...(byUnit.get(sheet.unit) ?? []), ...gone] }
  })
}
