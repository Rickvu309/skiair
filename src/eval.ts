import { findingOf, parseCard } from "./card.ts"
import { SetupError } from "./config.ts"
import { allUnits, columns, quoted, type Context } from "./commands.ts"
import { drawUnits, type Only } from "./run.ts"
import { changedScope, selectUnits } from "./select.ts"
import { breakText, cheapStages, type Cheap, type LookFailure } from "./stages.ts"
import { fromBefore, noteOf, type Given, type PairState } from "./tally.ts"
import { faultText } from "./fault.ts"
import type { Judged, Pair } from "./judging.ts"
import type { Card, Unit } from "./types.ts"

export type EvalOptions = Only & { readonly units: readonly string[]; readonly changed: boolean; readonly base: string; readonly reaskNotes?: boolean }

const cardOf = (context: Context, unit: Unit): Card | Error | undefined => {
  let raw: unknown
  try {
    raw = context.project.config.adapter.card?.(unit)
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
  return parseCard(unit, raw)
}

export const count = (total: number, word: string, words = `${word}s`): string => `${String(total)} ${total === 1 ? word : words}`

const lookName = (look: LookFailure): string[] => (look.case === undefined ? [look.look] : [look.look, look.case])

const failureRows = (cheap: Extract<Cheap, { status: "failed" }>): string[][] => [
  ...cheap.problems.map((problem) => [cheap.unit.id, cheap.stage, problem]),
  ...cheap.looks.flatMap((look) => [
    ...(look.error === undefined ? [] : [[cheap.unit.id, ...lookName(look), cheap.stage, look.error]]),
    ...(look.findings ?? []).map((finding) => [
      cheap.unit.id,
      ...lookName(look),
      cheap.stage,
      `${finding.code}  ${finding.message}${finding.at === undefined ? "" : ` (at ${finding.at})`}`,
    ]),
    ...(look.breaks ?? []).map((each) => [cheap.unit.id, ...lookName(look), cheap.stage, breakText(each)]),
  ]),
]

const known = (results: readonly { readonly findings: readonly unknown[] }[]): number => results.reduce((sum, result) => sum + result.findings.length, 0)

const passedRow = (cheap: Extract<Cheap, { status: "ready" }>): string[] => [
  cheap.unit.id,
  "passed",
  [
    `${count(cheap.results.length, "look")}: ${known(cheap.results) === 0 ? "no findings" : `no finding gold lacks, ${count(known(cheap.results), "finding")} gold holds`}`,
    `${count(cheap.measures.length, "measure")} within limits`,
    `${count(cheap.settled.length, "rule")} settled by ${cheap.card.rules.some((rule) => rule.settledBy !== undefined && findingOf(rule.settledBy) !== undefined) ? "checks" : "measures"}`,
  ].join(", "),
]

export const plainCheap = (cheap: Cheap) => {
  if (cheap.status === "no card") return { unit: cheap.unit.id, status: cheap.status }
  if (cheap.status === "failed") {
    return { unit: cheap.unit.id, status: cheap.status, stage: cheap.stage, looks: cheap.looks, problems: cheap.problems }
  }
  return {
    unit: cheap.unit.id,
    status: cheap.status,
    looks: cheap.results.length,
    measures: cheap.measures,
    settled: cheap.settled,
    asks: cheap.asks.map((rule) => rule.id),
  }
}

export const cheapLines = (checked: readonly Cheap[]): string[] => {
  const ready = checked.filter((cheap) => cheap.status === "ready")
  const failed = checked.filter((cheap) => cheap.status === "failed")
  if (checked.length === 0) return ["no unit to evaluate"]
  return [
    ...columns(failed.flatMap(failureRows)),
    ...columns(
      checked.flatMap((cheap) => (cheap.status === "no card" ? [[cheap.unit.id, "no card"]] : cheap.status === "ready" ? [passedRow(cheap)] : [])),
    ),
    ...(ready.length === 0
      ? []
      : [
          `ready for judges: ${ready
            .map((cheap) => `${cheap.unit.id} (${count(cheap.asks.length, "rule")} to ask in ${count(cheap.results.length, "look")})`)
            .join(", ")}`,
        ]),
    ...(failed.length === 0 ? [] : [`fix them, then run: skiair eval ${quoted(failed.map((cheap) => cheap.unit.id))}`]),
  ]
}

export type Accepting = { readonly images: boolean }

export const cheapPass = async (context: Context, options: EvalOptions, warnings?: Set<string>, accepting?: Accepting, scoped?: readonly Unit[]): Promise<Cheap[]> => {
  if (scoped === undefined && options.units.length === 0 && !options.changed) {
    throw new SetupError("eval needs unit ids or globs, or --changed; run `skiair list` to see the units")
  }
  const { project } = context
  const units = scoped ?? (await (async () => {
    const all = await allUnits(project)
    const chosen = selectUnits(all, options.units)
    return options.changed ? (await changedScope(project, all, chosen, options.base, "eval")).units : chosen
  })())
  const cards = new Map(units.map((unit) => [unit, cardOf(context, unit)] as const))
  const carded = (unit: Unit): boolean => cards.get(unit) !== undefined && !(cards.get(unit) instanceof Error)
  const drawing = accepting === undefined ? units.filter(carded) : units
  const images = accepting?.images === true ? "unless-same" : "none"
  const sheets = await drawUnits(project, drawing, {
    only: options,
    want: { data: false, images },
    wantOf: (unit) => ({ data: false, images, measures: carded(unit), places: carded(unit) && (project.config.judges ?? []).length > 0 }),
    warn: (line) => warnings?.add(line),
    ...(context.jobs === undefined ? {} : { jobs: context.jobs }),
    ...(context.crew === undefined ? {} : { crew: context.crew }),
  })
  const byUnit = new Map(sheets.map((sheet) => [sheet.unit, sheet.results]))
  const policy = project.config.findings ?? "gold"
  const rule = policy === "refuse" ? "refuse" : accepting === undefined ? "gold" : "accepting"
  return units.map((unit): Cheap => {
    const card = cards.get(unit)
    if (card instanceof Error) return cheapStages(unit, undefined, byUnit.get(unit) ?? [], [`the adapter's card() failed: ${card.message}`], rule)
    return cheapStages(unit, card, byUnit.get(unit) ?? [], [], rule)
  })
}

const answerLine = (given: Given): string => {
  const answer = given.answer
  if (answer === undefined) return `    ${given.judge} (${given.vendor})  no answer`
  const said = answer.answer !== "no" ? answer.answer : answer.fault !== undefined ? `no: ${faultText(answer.fault)}` : `no, a note: ${noteOf(answer) ?? ""}`
  return `    ${given.judge} (${given.vendor})  ${said}  ${answer.evidence}`
}

const stateOrder: readonly PairState[] = ["pass", "provisional", "no", "unanswered"]

const pairDetail = (pair: Pair): string[] => {
  if (pair.state === "no") return [`  no  ${pair.rule}`, ...pair.answers.map(answerLine)]
  if (pair.answers.some((given) => noteOf(given.answer) !== undefined)) return [`  note  ${pair.rule}`, ...pair.answers.map(answerLine)]
  const values = new Set(pair.answers.flatMap((given) => (given.answer === undefined ? [] : [given.answer.answer])))
  if (values.size < 2) return []
  return [`  yes and n/a agree  ${pair.rule}  ${pair.answers.flatMap((given) => (given.answer === undefined ? [] : [`${given.judge} (${given.vendor}) ${given.answer.answer}`])).join(", ")}`]
}


export const failedLines = (judged: Judged, command: string): string[] =>
  judged.reports.flatMap((report) => {
    if (report.failed.length === 0) return []
    const problems = report.failed.flatMap((failed) => failed.problems.filter((problem) => !problem.startsWith("refused again after")))
    const reasked = report.failed.some((failed) => failed.problems.some((problem) => problem.startsWith("refused again after")))
    const units = [...new Set(report.failed.flatMap((failed) => failed.units))]
    return [
      `${report.judge}: ${String(report.failed.length)} of ${count(report.batches, "batch", "batches")} stored nothing${reasked ? " after one re-ask" : ""} (${count(problems.length, "problem")}; first: ${problems[0] ?? ""}); this judge round still counts; --json lists every problem; run it again: skiair ${command} ${quoted(units)}`,
    ]
  })

export const judgedLines = (judged: Judged): string[] => {
  const looks = Map.groupBy(judged.pairs, (pair) => `${pair.unit}\0${pair.look}\0${pair.case ?? ""}`)
  const lines: string[] = []
  for (const pairs of looks.values()) {
    const first = pairs[0] as Pair
    const tally = stateOrder
      .map((state) => [state, pairs.filter((pair) => pair.state === state).length] as const)
      .filter(([, total]) => total > 0)
      .map(([state, total]) => `${String(total)} ${state}`)
      .join(", ")
    lines.push(`${[first.unit, first.look, ...(first.case === undefined ? [] : [first.case])].join("  ")}  ${count(pairs.length, "rule")}: ${tally}`)
    const provisional = pairs.filter((pair) => pair.state === "provisional")
    if (provisional.length > 0) {
      const vendors = [...new Set(provisional[0]?.answers.map((given) => given.vendor))].join(", ")
      lines.push(`  provisional, one vendor (${vendors}): ${provisional.map((pair) => pair.rule).join(", ")}`)
    }
    for (const pair of pairs) lines.push(...pairDetail(pair))
  }
  const legacy = judged.pairs.filter((pair) => pair.answers.some((given) => fromBefore(given.answer)))
  if (legacy.length > 0) {
    const total = legacy.reduce((sum, pair) => sum + pair.answers.filter((given) => fromBefore(given.answer)).length, 0)
    lines.push(
      `${count(total, "objection")} ${total === 1 ? "was" : "were"} stored before 0.4.0 with no fault kind, so ${total === 1 ? "it is a note" : "they are notes"}; to have them judged again: skiair eval ${quoted([...new Set(legacy.map((pair) => pair.unit))])} --reask-notes`,
    )
  }
  const asked = judged.reports.reduce((sum, report) => sum + report.asked, 0)
  if (judged.pairs.length > 0 || asked > 0 || judged.reports.some((report) => report.failed.length > 0)) {
    lines.push(
      asked === 0 && judged.reports.every((report) => report.failed.length === 0)
        ? "every answer was already stored; no judge was asked"
        : `asked ${judged.reports.map((report) => `${report.judge} ${count(report.asked, "answer")} in ${count(report.batches, "batch", "batches")}`).join(", ")}`,
    )
  }
  lines.push(...failedLines(judged, "eval"))
  for (const unit of judged.unpainted) lines.push(`${unit}: the adapter draws no image, so no judge can see it; give its drawings an image()`)
  return lines
}
