import { rmSync } from "node:fs"
import { saveAnswers, storedAnswer, type Book, type Fresh } from "./answers.ts"
import { ruleKey } from "./shown.ts"
import { defaultMaxImages, freeze, planBatches, type Picture } from "./batch.ts"
import { cachedImage } from "./cache.ts"
import type { Context } from "./commands.ts"
import { configName, SetupError } from "./config.ts"
import type { Digest } from "./digest.ts"
import { frozenDir, isPng } from "./frozen.ts"
import { goldFile, today } from "./gold.ts"
import { whileJudging } from "./lock.ts"
import { runWithReask } from "./reask.ts"
import { bookOf, takeRound } from "./rounds.ts"
import { drawUnits, type Only } from "./run.ts"
import type { Cheap } from "./stages.ts"
import { givenBy, noteOf, pairState, type Given, type PairState } from "./tally.ts"
import { faultsOf, judgedNo } from "./fault.ts"
import type { Judge, Rule, Unit } from "./types.ts"

export type Ready = Extract<Cheap, { status: "ready" }>

export type FailedBatch = { readonly batch: number; readonly of: number; readonly units: readonly string[]; readonly problems: readonly string[] }
export type JudgeReport = { readonly judge: string; readonly batches: number; readonly asked: number; readonly stored: number; readonly failed: readonly FailedBatch[] }
export type Pair = { readonly unit: string; readonly look: string; readonly case?: string; readonly rule: string; readonly state: PairState; readonly answers: readonly Given[] }
export type Spent = { readonly round: number; readonly used: number }
export type Judged = {
  readonly reports: readonly JudgeReport[]
  readonly pairs: readonly Pair[]
  readonly unpainted: readonly string[]
  readonly rounds: ReadonlyMap<Unit, Spent>
  readonly spent: readonly Unit[]
  readonly books: ReadonlyMap<Unit, Book>
}

const safeId = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export const judgesOf = (context: Context): { judges: readonly Judge[]; minVendors: number } => {
  const { config } = context.project
  const file = configName(context.project)
  const judges = config.judges ?? []
  if (!Array.isArray(judges)) throw new SetupError(`${file}: judges must be a list of { id, vendor, run }`)
  const ids = new Set<string>()
  for (const judge of judges) {
    if (typeof judge?.id !== "string" || !safeId.test(judge.id) || judge.id.startsWith("person.")) {
      throw new SetupError(`${file}: each judge needs an id of letters, digits, dots, dashes or underscores that does not start with "person."; got ${JSON.stringify(judge?.id)}`)
    }
    if (ids.has(judge.id)) throw new SetupError(`${file}: two judges have the id ${judge.id}; ids must be unique`)
    ids.add(judge.id)
    if (typeof judge.vendor !== "string" || judge.vendor === "") throw new SetupError(`${file}: judge ${judge.id} needs a vendor`)
    if (typeof judge.run !== "function") throw new SetupError(`${file}: judge ${judge.id} needs a run function`)
    if (judge.model !== undefined && (typeof judge.model !== "string" || judge.model.trim() === "")) throw new SetupError(`${file}: judge ${judge.id}'s model must be text that is not blank, or left out`)
    if (judge.maxImages !== undefined && (!Number.isInteger(judge.maxImages) || judge.maxImages < 1)) {
      throw new SetupError(`${file}: judge ${judge.id}'s maxImages must be a whole number of at least 1`)
    }
    if (judge.loop !== undefined && typeof judge.loop !== "boolean") throw new SetupError(`${file}: judge ${judge.id}'s loop must be true or false, or left out`)
    if (judge.compare !== undefined && typeof judge.compare !== "function") throw new SetupError(`${file}: judge ${judge.id}'s compare must be a function, or left out`)
  }
  const minVendors = config.minVendors ?? 2
  if (!Number.isInteger(minVendors) || minVendors < 1) throw new SetupError(`${file}: minVendors must be a whole number of at least 1`)
  return { judges, minVendors }
}

export const canPass = (file: string, judges: readonly Judge[], minVendors: number): void => {
  if (judges.length === 0) return
  const vendors = [...new Set(judges.map((judge) => judge.vendor))].sort()
  if (vendors.length < minVendors) {
    throw new SetupError(
      `${file}: minVendors is ${String(minVendors)}, but the judges come from ${String(vendors.length)} ${vendors.length === 1 ? "vendor" : "vendors"} (${vendors.join(", ")}), so no rule can pass accept; add a judge from another vendor, or lower minVendors`,
    )
  }
  if (judges.every((judge) => judge.loop === true)) {
    throw new SetupError(`${file}: every judge is marked loop: true, so accept has no judge of its own and no rule can pass; add a judge without loop: true`)
  }
}

export const loopJudgesOf = (judges: readonly Judge[]): readonly Judge[] => (judges.some((judge) => judge.loop === true) ? judges.filter((judge) => judge.loop === true) : judges)

export const digestsOf = (each: Ready): Digest[] => [...new Set(each.results.flatMap((result) => (result.digest === undefined ? [] : [result.digest])))]

export const missing = (book: Book, judge: Judge, each: Ready, rules: readonly Rule[] = each.asks, reaskNotes = false): { digest: Digest; rules: Rule[] }[] =>
  digestsOf(each).flatMap((digest) => {
    const lacking = rules.filter((rule) => {
      const stored = storedAnswer(book, judge, digest, ruleKey(each.card, rule))
      return stored === undefined || (reaskNotes && noteOf(stored) !== undefined)
    })
    return lacking.length === 0 ? [] : [{ digest, rules: lacking }]
  })

export const booksOf = (context: Context, ready: readonly Ready[]): Map<Unit, Book> => {
  const { root, config } = context.project
  return new Map(ready.map((each) => [each.unit, bookOf(goldFile(root, config.adapter, each.unit), each.unit.id, root)] as const))
}

type Need = { readonly unit: Unit; readonly ready: Ready; readonly digest: Digest; readonly rules: readonly Rule[] }

const lookKey = (unit: Unit, look: string, name: string | undefined): string => `${unit.id}\0${look}\0${name ?? ""}`

const images = async (context: Context, needs: readonly Need[], only: Only, warnings?: Set<string>): Promise<{ found: Map<Digest, Uint8Array>; unpainted: string[] }> => {
  const { root } = context.project
  const found = new Map<Digest, Uint8Array>()
  for (const need of needs) {
    const cached = cachedImage(root, need.digest)
    if (cached !== undefined) found.set(need.digest, cached)
  }
  const wanted = new Set(
    needs.flatMap((need) =>
      found.has(need.digest)
        ? []
        : need.ready.results.filter((result) => result.digest === need.digest).map((result) => lookKey(need.unit, result.look, result.case)),
    ),
  )
  const units = [...new Set(needs.filter((need) => !found.has(need.digest)).map((need) => need.unit))]
  const sheets =
    units.length === 0
      ? []
      : await drawUnits(context.project, units, {
          only,
          pick: (unit, look) => wanted.has(lookKey(unit, look.id, look.case)),
          want: { data: false, images: "all" },
          ...(context.jobs === undefined ? {} : { jobs: context.jobs }),
          ...(context.crew === undefined ? {} : { crew: context.crew }),
          warn: (line) => warnings?.add(line),
        })
  for (const result of sheets.flatMap((sheet) => sheet.results)) {
    if (result.digest !== undefined && result.image !== undefined) found.set(result.digest, result.image)
  }
  for (const [digest, image] of found) {
    if (!isPng(image)) {
      const owner = needs.find((need) => need.digest === digest)
      throw new SetupError(`the image() of ${owner?.unit.id ?? "a unit"} does not return a PNG; judges read PNG files, so return PNG bytes`)
    }
  }
  const unpainted = [...new Set(needs.filter((need) => !found.has(need.digest)).map((need) => need.unit.id))]
  return { found, unpainted }
}

export type Asking = {
  readonly judges: readonly Judge[]
  readonly minVendors: number
  readonly reaskNotes?: boolean
}

const needsOf = (asking: Asking, books: ReadonlyMap<Unit, Book>, ready: readonly Ready[]): Map<Judge, Need[]> =>
  new Map(
    asking.judges.map((judge) => [
      judge,
      ready.flatMap((each) => missing(books.get(each.unit) as Book, judge, each, each.asks, asking.reaskNotes === true).map((need): Need => ({ unit: each.unit, ready: each, ...need }))),
    ]),
  )

const idle = (judges: readonly Judge[]): JudgeReport[] => judges.map((judge) => ({ judge: judge.id, batches: 0, asked: 0, stored: 0, failed: [] }))

export const judgeUnits = async (context: Context, ready: readonly Ready[], asking: Asking, only: Only, warnings?: Set<string>): Promise<Judged> => {
  const { root, config } = context.project
  const golds = new Map(ready.map((each) => [each.unit, goldFile(root, config.adapter, each.unit)] as const))
  const wanting = new Set([...needsOf(asking, booksOf(context, ready), ready).values()].flat().map((need) => need.unit))
  const asked = ready.filter((each) => wanting.has(each.unit))
  if (asked.length === 0) {
    const books = booksOf(context, ready)
    return { reports: idle(asking.judges), pairs: pairsOf(ready, books, asking.judges, asking.minVendors), unpainted: [], rounds: new Map(), spent: [], books }
  }
  return await whileJudging(
    asked.map((each) => golds.get(each.unit) as string),
    async (): Promise<Judged> => {
      const books = booksOf(context, ready)
      const needs = needsOf(asking, books, asked)
      const { found, unpainted } = await images(context, [...needs.values()].flat(), only, warnings)
      const seen = new Set([...needs.values()].flat().filter((need) => found.has(need.digest)).map((need) => need.unit))
      const rounds = new Map<Unit, Spent>()
      const spent: Unit[] = []
      for (const { unit } of asked) {
        if (!seen.has(unit)) continue
        const taken = takeRound(golds.get(unit) as string, unit.id, root)
        if ("spent" in taken) spent.push(unit)
        else rounds.set(unit, taken)
      }
      const at = today(context.now())
      const reports = await Promise.all(
        asking.judges.map(async (judge): Promise<JudgeReport> => {
          const needOf = (picture: Picture): Need => (needs.get(judge) ?? []).find((each) => each.unit === picture.unit && each.digest === picture.digest) as Need
          const pictures: Picture[] = (needs.get(judge) ?? []).flatMap((need) => {
            const image = found.get(need.digest)
            return image === undefined || !rounds.has(need.unit) ? [] : [{ unit: need.unit, card: need.ready.card, digest: need.digest, image, rules: need.rules }]
          })
          const planned = planBatches(pictures, judge.maxImages ?? defaultMaxImages)
          const failed: FailedBatch[] = []
          let asks = 0
          let stored = 0
          for (const [index, batch] of planned.entries()) {
            const dir = frozenDir("judge")
            const frozen = freeze(dir, batch)
            asks += frozen.batch.asks.length
            const outcome = await runWithReask(judge, frozen, batch)
            rmSync(dir, { recursive: true, force: true })
            const units = [...new Set(batch.pictures.map((picture) => picture.unit.id))]
            if (!("answers" in outcome)) {
              failed.push({ batch: index + 1, of: planned.length, units, problems: outcome.problems })
              continue
            }
            for (const [unit, group] of Map.groupBy(
              batch.pictures.map((picture, offset) => ({ picture, name: frozen.names[offset] as string })),
              ({ picture }) => picture.unit,
            )) {
              const round = (rounds.get(unit) as Spent).round
              const fresh: Fresh[] = group.flatMap(({ picture, name }) =>
                picture.rules.map((rule) => {
                  const given = outcome.answers[name]?.[rule.id]
                  const answer = given?.answer ?? "no"
                  const places = needOf(picture).ready.results.find((result) => result.digest === picture.digest)?.places
                  return {
                    judge: judge.id,
                    look: picture.digest,
                    rule: ruleKey(picture.card, rule),
                    stored: {
                      rule: rule.id,
                      answer,
                      evidence: (given?.evidence ?? "").trim(),
                      ...(answer === "no" ? judgedNo((given as { fault?: unknown } | undefined)?.fault, faultsOf(picture.card), places) : {}),
                      at,
                      round,
                      vendor: judge.vendor,
                      ...(judge.model === undefined ? {} : { model: judge.model }),
                    },
                  }
                }),
              )
              books.set(unit, saveAnswers(golds.get(unit) as string, unit.id, root, fresh))
              stored += fresh.length
            }
          }
          return { judge: judge.id, batches: planned.length, asked: asks, stored, failed }
        }),
      )
      return { reports, pairs: pairsOf(ready, books, asking.judges, asking.minVendors), unpainted, rounds, spent, books }
    },
  )
}

export const pairsOf = (ready: readonly Ready[], books: ReadonlyMap<Unit, Book>, voters: readonly Judge[], minVendors: number): Pair[] =>
  ready.flatMap((each) =>
    each.results.flatMap((result) =>
      each.asks.map((rule): Pair => {
        const answers = givenBy(
          voters,
          (judge) => (result.digest === undefined ? undefined : storedAnswer(books.get(each.unit) as Book, judge, result.digest, ruleKey(each.card, rule))),
        )
        return {
          unit: each.unit.id,
          look: result.look,
          ...(result.case === undefined ? {} : { case: result.case }),
          rule: rule.id,
          state: pairState(answers, minVendors),
          answers,
        }
      }),
    ),
  )
