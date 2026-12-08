import { spawnSync } from "node:child_process"
import { globSync } from "node:fs"
import path from "node:path"
import { SetupError } from "./config.ts"
import { readText, realPath, remove, replace, sameText, shownPath } from "./files.ts"
import { lockGold } from "./lock.ts"
import { isRecord } from "./diff.ts"
import type { Digest } from "./digest.ts"
import type { Adapter, Finding, Look, Unit } from "./types.ts"

export type Overridden = { readonly reason: string; readonly look?: string; readonly case?: string; readonly detail: string }
export type GoldLook = { readonly data: Digest; readonly by: string; readonly at: string; readonly findings?: readonly Finding[]; readonly overrode?: readonly Overridden[] }
type Looks = Readonly<Record<string, GoldLook>>
export type Accepted = {
  readonly card?: Digest
  readonly rounds?: number
  readonly round?: number
  readonly warnings?: readonly string[]
}
export type Gold = Accepted & { readonly unit: string; readonly looks: Looks; readonly cases?: Readonly<Record<string, Looks>> }

export const goldMarker = "gold 1"

export { lockGold, LockError } from "./lock.ts"
export type GoldEntry = { readonly look: Look; readonly gold: GoldLook }

export const goldFile = (root: string, adapter: Adapter, unit: Unit): string =>
  path.resolve(root, adapter.goldPath?.(unit) ?? path.join("skiair", `${unit.id}.gold.json`))

export const defaultGold: readonly string[] = ["skiair/**/*.gold.json"]

export const ignorePatterns = ["*.gold.json.*", "*.answers.json.*"] as const

export const unignored = (root: string, gold: string): string | undefined =>
  spawnSync("git", ["check-ignore", "-q", "--", `${gold}.lock`], { cwd: root, stdio: "ignore" }).status === 1
    ? `git does not ignore the lock and temporary files skiair keeps beside gold for a moment, so \`git add -A\` can stage one; add these two lines to .gitignore: ${(gold.endsWith(".gold.json") ? ignorePatterns : [`${path.basename(gold)}.*`, ignorePatterns[1]]).join("  ")}`
    : undefined

const known = new WeakMap<readonly Unit[], Map<string, string>>()

export const goldFiles = (root: string, adapter: Adapter, units: readonly Unit[], globs: readonly string[] = defaultGold): Map<string, string> => {
  const seen = known.get(units)
  if (seen !== undefined) return seen
  const files = new Map<string, string>()
  const owners = new Map<string, string>()
  const problems: string[] = []
  for (const unit of units) {
    if (typeof unit.id !== "string" || unit.id === "") throw new SetupError(`units() lists a unit whose id is ${JSON.stringify(unit.id)}; an id is a string that is not empty`)
    if (unit.id.includes("\\")) throw new SetupError(`units() lists the unit ${unit.id}, whose id holds a backslash, which names another gold file on Windows than on Linux and macOS; use / between the parts of an id`)
    let file: string
    try {
      file = goldFile(root, adapter, unit)
    } catch (error) {
      throw new SetupError(`goldPath failed for unit ${unit.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const relative = path.relative(root, file)
    const owner = owners.get(file)
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
      problems.push(`the gold file of unit ${unit.id} is outside the root ${root}: ${file}; give it an id without "..", or a goldPath inside the root`)
    } else if (owner !== undefined) {
      problems.push(`units ${owner} and ${unit.id} share the gold file ${shownPath(root, file)}; give each unit its own id, or its own goldPath`)
    } else if (!globs.some((glob) => path.posix.matchesGlob(shownPath(root, file), glob))) {
      problems.push(
        `the gold file of unit ${unit.id}, ${shownPath(root, file)}, matches no glob in gold (${globs.join(", ")}); list where your goldPath puts gold in the config's gold, such as gold: ["${path.posix.dirname(shownPath(root, file))}/*.json"]`,
      )
    }
    owners.set(file, unit.id)
    files.set(unit.id, file)
  }
  if (problems.length > 0) throw new SetupError(problems.join("\n"))
  known.set(units, files)
  return files
}

const digestShape = /^sha256:[0-9a-f]{64}$/

const looksProblem = (looks: unknown): boolean =>
  !isRecord(looks) ||
  Object.values(looks).some(
    (look) =>
      !isRecord(look) ||
      typeof look["data"] !== "string" ||
      !digestShape.test(look["data"]) ||
      typeof look["by"] !== "string" ||
      typeof look["at"] !== "string" ||
      (look["findings"] !== undefined &&
        (!Array.isArray(look["findings"]) ||
          look["findings"].some((each) => !isRecord(each) || typeof each["code"] !== "string" || typeof each["message"] !== "string" || (each["at"] !== undefined && typeof each["at"] !== "string")))) ||
      (look["overrode"] !== undefined && (!Array.isArray(look["overrode"]) || look["overrode"].some((each) => !isRecord(each) || typeof each["detail"] !== "string"))),
  )

const count = (value: unknown): boolean => value === undefined || (Number.isInteger(value) && (value as number) >= 0)

const shapeProblem = (parsed: Record<string, unknown>): boolean =>
  typeof parsed["unit"] !== "string" ||
  looksProblem(parsed["looks"] ?? {}) ||
  !isRecord(parsed["cases"] ?? {}) ||
  Object.values((parsed["cases"] ?? {}) as Record<string, unknown>).some(looksProblem) ||
  (parsed["card"] !== undefined && (typeof parsed["card"] !== "string" || !digestShape.test(parsed["card"]))) ||
  !count(parsed["rounds"]) ||
  !count(parsed["round"]) ||
  (parsed["warnings"] !== undefined && (!Array.isArray(parsed["warnings"]) || parsed["warnings"].some((line) => typeof line !== "string")))

const parseGold = (file: string, text: string, root: string): Gold => {
  const shown = shownPath(root, file)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    if (/^(<{7}|={7}|>{7})/m.test(text)) throw new Error(`${shown} holds a merge conflict; keep one side, or delete the file and accept again`)
    throw new Error(`${shown} is not JSON (${error instanceof Error ? error.message : String(error)}); fix it, or delete it and accept again`)
  }
  if (!isRecord(parsed) || parsed["skiair"] !== goldMarker) {
    throw new Error(`${shown} is not a skiair gold file: it has no "skiair": "${goldMarker}" line; delete it and accept again`)
  }
  if (shapeProblem(parsed)) throw new Error(`${shown} is not a skiair gold file; fix or delete it, then run \`skiair accept\``)
  const { skiair: _marker, ...gold } = parsed as Gold & { skiair: string }
  return { ...gold, looks: gold.looks ?? {} }
}

const goldIn = (file: string, text: string, unit: string | undefined, root: string): Gold => {
  const gold = parseGold(file, text, root)
  if (unit !== undefined && gold.unit !== unit) {
    throw new Error(`${shownPath(root, file)} holds the gold of ${gold.unit}, not ${unit}; fix its goldPath, or delete the file and accept again`)
  }
  return gold
}

export const readGold = (file: string, unit: string | undefined, root: string): Gold | undefined => {
  const text = readText(root, file)
  return text === undefined ? undefined : goldIn(file, text, unit, root)
}

const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined

export const goldOf = (gold: Gold | undefined, look: Look): GoldLook | undefined =>
  own(look.case === undefined ? gold?.looks : own(gold?.cases, look.case), look.id)

export const goldEntries = (gold: Gold | undefined): GoldEntry[] => [
  ...Object.entries(gold?.looks ?? {}).map(([id, entry]) => ({ look: { id }, gold: entry })),
  ...Object.entries(gold?.cases ?? {}).flatMap(([name, looks]) =>
    Object.entries(looks).map(([id, entry]) => ({ look: { id, case: name }, gold: entry })),
  ),
]

const record = <T>(): Record<string, T> => Object.create(null) as Record<string, T>

const findingKey = (finding: Finding): string => JSON.stringify([finding.code, finding.at ?? "", finding.message])

export const sortedFindings = (findings: readonly Finding[]): Finding[] =>
  [...findings]
    .map(({ code, message, at }) => ({ code, message, ...(at === undefined ? {} : { at }) }))
    .sort((a, b) => (findingKey(a) < findingKey(b) ? -1 : findingKey(a) > findingKey(b) ? 1 : 0))

export const sameFindings = (a: readonly Finding[] | undefined, b: readonly Finding[] | undefined): boolean =>
  JSON.stringify(sortedFindings(a ?? []).map(findingKey)) === JSON.stringify(sortedFindings(b ?? []).map(findingKey))

export const findingsOutside = (findings: readonly Finding[], gold: readonly Finding[] | undefined): Finding[] => {
  const held = new Set((gold ?? []).map(findingKey))
  return findings.filter((finding) => !held.has(findingKey(finding)))
}

const sorted = (looks: Looks): Record<string, GoldLook> => {
  const out = record<GoldLook>()
  for (const id of Object.keys(looks).sort()) {
    const look = looks[id]
    if (look !== undefined) {
      out[id] = {
        data: look.data,
        by: look.by,
        at: look.at,
        ...(look.findings === undefined || look.findings.length === 0 ? {} : { findings: sortedFindings(look.findings) }),
        ...(look.overrode === undefined ? {} : { overrode: look.overrode }),
      }
    }
  }
  return out
}

export const goldFrom = (unit: string, entries: readonly GoldEntry[]): Gold => {
  const looks = record<GoldLook>()
  const cases = record<Record<string, GoldLook>>()
  for (const { look, gold } of entries) {
    if (look.case === undefined) looks[look.id] = gold
    else (cases[look.case] ??= record<GoldLook>())[look.id] = gold
  }
  return { unit, looks, ...(Object.keys(cases).length === 0 ? {} : { cases }) }
}

export const goldText = (gold: Gold): string => {
  const names = Object.keys(gold.cases ?? {}).sort()
  const cases = record<Record<string, GoldLook>>()
  for (const name of names) cases[name] = sorted(own(gold.cases, name) ?? {})
  const hasLooks = Object.keys(gold.looks).length > 0 || names.length === 0
  const top = {
    skiair: goldMarker,
    unit: gold.unit,
    ...(gold.card === undefined ? {} : { card: gold.card }),
    ...(gold.rounds === undefined ? {} : { rounds: gold.rounds }),
    ...(gold.round === undefined ? {} : { round: gold.round }),
    ...(gold.warnings === undefined || gold.warnings.length === 0 ? {} : { warnings: gold.warnings }),
    ...(hasLooks ? { looks: sorted(gold.looks) } : {}),
    ...(names.length === 0 ? {} : { cases }),
  }
  return `${JSON.stringify(top, null, 2)}\n`
}

export const besideGold = (gold: string, kind: string): string => `${gold.endsWith(".gold.json") ? gold.slice(0, -".gold.json".length) : gold}.${kind}.json`


export type Held = { readonly gold: string }

export const updateBeside = (root: string, gold: string, file: string, next: (before: string | undefined) => string | null | undefined, held?: Held): boolean => {
  const work = (): boolean => {
    const before = readText(root, file)
    const text = next(before)
    if (text === undefined || (text !== null && sameText(text, before))) return false
    if (text === null) {
      if (before === undefined) return false
      remove(root, file)
    } else replace(root, file, text)
    return true
  }
  return held?.gold === gold ? work() : lockGold(gold, work)
}

export const holdingGold = <T>(file: string, work: (held: Held) => T): T => lockGold(file, () => work({ gold: file }))

export const acceptHeld = (held: Held, unit: string, verdicts: readonly Verdict[], by: string, at: string, root: string, accepted: Accepted = {}): boolean => {
  const file = held.gold
  const before = readText(root, file)
  const text = goldText(merged(unit, before === undefined ? undefined : goldIn(file, before, unit, root), verdicts, by, at, accepted))
  if (sameText(text, before)) return false
  replace(root, file, text)
  return true
}

export type Verdict = { readonly look: Look; readonly data: Digest | undefined; readonly findings?: readonly Finding[]; readonly overrode?: readonly Overridden[] }

const merged = (unit: string, gold: Gold | undefined, verdicts: readonly Verdict[], by: string, at: string, accepted: Accepted): Gold => {
  const named = (look: Look): boolean => verdicts.some((verdict) => verdict.look.id === look.id && verdict.look.case === look.case)
  const kept = goldEntries(gold).filter((entry) => !named(entry.look))
  const fresh = verdicts.flatMap(({ look, data, findings, overrode }): GoldEntry[] => {
    if (data === undefined) return []
    const old = goldOf(gold, look)
    const kept = old !== undefined && old.data === data && sameFindings(old.findings, findings) && overrode === undefined
    return [{ look, gold: kept ? old : { data, by, at, ...(findings === undefined || findings.length === 0 ? {} : { findings }), ...(overrode === undefined ? {} : { overrode }) } }]
  })
  const round = accepted.round === undefined ? undefined : Math.max(accepted.round, gold?.round ?? 0)
  return { ...accepted, ...(round === undefined ? {} : { round }), ...goldFrom(unit, [...kept, ...fresh]) }
}

export const dropGold = (root: string, file: string): void => lockGold(file, () => remove(root, file))

export type Stray = { readonly file: string; readonly gold?: Gold; readonly error?: string }

const skipped = new Set(["node_modules", ".git", ".skiair"])

const within = (root: string, file: string): boolean => {
  try {
    const relative = path.relative(realPath(root), realPath(file))
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  } catch {
    return false
  }
}

const markedGold = (text: string): boolean => {
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) && parsed["skiair"] === goldMarker
  } catch {
    return /"skiair"\s*:\s*"gold 1"/.test(text)
  }
}

export const strayGold = (root: string, claimed: ReadonlySet<string>, globs: readonly string[] = defaultGold): Stray[] =>
  globSync([...globs], { cwd: root, exclude: (entry) => skipped.has(path.basename(entry)) })
    .map((relative) => path.resolve(root, relative))
    .filter((file) => !claimed.has(file) && file.endsWith(".json") && within(root, file))
    .sort()
    .flatMap((file): Stray[] => {
      let text: string | undefined
      try {
        text = readText(root, file)
      } catch {
        return []
      }
      if (text === undefined) return []
      if (!markedGold(text)) return []
      try {
        return [{ file, gold: parseGold(file, text, root) }]
      } catch (error) {
        return [{ file, error: error instanceof Error ? error.message : String(error) }]
      }
    })

export const today = (now: Date): string => now.toISOString().slice(0, 10)
