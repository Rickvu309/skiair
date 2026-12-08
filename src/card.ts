import { SetupError } from "./config.ts"
import { defaultFaults } from "./fault.ts"
import type { Card, FaultKind, Measure, Rule, Unit } from "./types.ts"

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)

const absent = (value: unknown): value is null | undefined => value === undefined || value === null

const quote = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

type Field = (what: string) => never

const optionalText = (value: unknown, fail: Field): string | undefined => {
  if (absent(value)) return undefined
  return isText(value) ? value : fail(`must be text that is not blank, or left out; got ${quote(value)}`)
}

const optionalNumber = (value: unknown, fail: Field): number | undefined => {
  if (absent(value)) return undefined
  return isNumber(value) ? value : fail(`must be a finite number, or left out; got ${quote(value)}`)
}

const ruleOf = (raw: unknown, index: number, fail: (field: string, what: string) => never): Rule => {
  const at = `rules[${String(index)}]`
  if (!isRecord(raw)) return fail(at, `must be { id, rule }; got ${quote(raw)}`)
  if (!isText(raw["id"])) return fail(`${at}.id`, `must be text that is not blank; got ${quote(raw["id"])}`)
  const named = `rules[${raw["id"]}]`
  if (!isText(raw["rule"])) return fail(`${named}.rule`, `must be the question as text; got ${quote(raw["rule"])}`)
  const when = optionalText(raw["when"], (what) => fail(`${named}.when`, what))
  const settledBy = optionalText(raw["settledBy"], (what) => fail(`${named}.settledBy`, what))
  return { id: raw["id"], rule: raw["rule"], ...(when === undefined ? {} : { when }), ...(settledBy === undefined ? {} : { settledBy }) }
}

const measureOf = (raw: unknown, index: number, fail: (field: string, what: string) => never): Measure => {
  const at = `measures[${String(index)}]`
  if (!isRecord(raw)) return fail(at, `must be { id, what }; got ${quote(raw)}`)
  if (!isText(raw["id"])) return fail(`${at}.id`, `must be text that is not blank; got ${quote(raw["id"])}`)
  const named = `measures[${raw["id"]}]`
  const what = optionalText(raw["what"], (problem) => fail(`${named}.what`, problem))
  const min = optionalNumber(raw["min"], (problem) => fail(`${named}.min`, problem))
  const max = optionalNumber(raw["max"], (problem) => fail(`${named}.max`, problem))
  const unit = optionalText(raw["unit"], (problem) => fail(`${named}.unit`, problem))
  if (min !== undefined && max !== undefined && min > max) return fail(named, `has min ${String(min)} above max ${String(max)}, so no value can pass`)
  return {
    id: raw["id"],
    what: what ?? raw["id"],
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(unit === undefined ? {} : { unit }),
  }
}

const kindShape = /^[a-z][a-z0-9-]*$/

const faultOf = (raw: unknown, index: number, fail: (field: string, what: string) => never): FaultKind => {
  const at = `faults[${String(index)}]`
  if (!isRecord(raw)) return fail(at, `must be { kind, what }; got ${quote(raw)}`)
  if (typeof raw["kind"] !== "string" || !kindShape.test(raw["kind"])) return fail(`${at}.kind`, `must be lowercase letters, digits and dashes, such as "wrong-value"; got ${quote(raw["kind"])}`)
  if (!isText(raw["what"])) return fail(`faults[${raw["kind"]}].what`, `must say in words what the fault is; got ${quote(raw["what"])}`)
  return { kind: raw["kind"], what: raw["what"] }
}

export const findingOf = (settledBy: string): string | undefined => (settledBy.startsWith("finding:") ? settledBy.slice("finding:".length) : undefined)

export const parseCard = (unit: Unit, raw: unknown): Card | undefined => {
  if (absent(raw)) return undefined
  const fail = (field: string, what: string): never => {
    throw new SetupError(`unit ${unit.id}: the card's ${field} ${what}`)
  }
  if (!isRecord(raw)) return fail("value", `must be { job, rules, measures }; got ${quote(raw)}`)
  if (!isText(raw["job"])) return fail("job", `must be text that is not blank; got ${quote(raw["job"])}`)
  const context = optionalText(raw["context"], (what) => fail("context", what))
  if (!Array.isArray(raw["rules"])) return fail("rules", `must be a list; got ${quote(raw["rules"])}`)
  if (!Array.isArray(raw["measures"])) return fail("measures", `must be a list; got ${quote(raw["measures"])}`)
  if (!absent(raw["faults"]) && !Array.isArray(raw["faults"])) return fail("faults", `must be a list of { kind, what }, or left out; got ${quote(raw["faults"])}`)
  const faults = absent(raw["faults"]) ? undefined : (raw["faults"] as unknown[]).map((fault, index) => faultOf(fault, index, fail))
  const kinds = new Set<string>()
  for (const fault of faults ?? []) {
    if (defaultFaults.some((each) => each.kind === fault.kind)) fail(`faults[${fault.kind}]`, "is already on skiair's list of fault kinds")
    if (kinds.has(fault.kind)) fail(`faults[${fault.kind}]`, "is listed twice")
    kinds.add(fault.kind)
  }
  const rules = raw["rules"].map((rule: unknown, index) => ruleOf(rule, index, fail))
  const measures = raw["measures"].map((measure: unknown, index) => measureOf(measure, index, fail))
  const ids = new Set<string>()
  for (const rule of rules) {
    if (ids.has(rule.id)) fail(`rules[${rule.id}]`, "is listed twice; rule ids must be unique")
    ids.add(rule.id)
  }
  const measured = new Set<string>()
  for (const measure of measures) {
    if (measured.has(measure.id)) fail(`measures[${measure.id}]`, "is listed twice; measure ids must be unique")
    measured.add(measure.id)
  }
  for (const rule of rules) {
    if (rule.settledBy === undefined) continue
    const finding = findingOf(rule.settledBy)
    if (finding !== undefined && finding.trim() === "") fail(`rules[${rule.id}].settledBy`, `names no finding; write finding:<code>, such as finding:low-contrast`)
    if (finding === undefined && !measured.has(rule.settledBy)) fail(`rules[${rule.id}].settledBy`, `names the measure ${rule.settledBy}, which the card does not have; name a measure on the card, or a finding as finding:<code>`)
  }
  return { job: raw["job"], ...(context === undefined ? {} : { context }), rules, measures, ...(faults === undefined || faults.length === 0 ? {} : { faults }) }
}
