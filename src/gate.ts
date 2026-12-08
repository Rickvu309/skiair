import { shownPath } from "./files.ts"
import { updateBook, type Book } from "./answers.ts"
import { ruleKey } from "./shown.ts"
import { allUnits, columns, emit, fixLines, named, order, plain, quoted, strayLine, strays, type Context } from "./commands.ts"
import { configName, SetupError } from "./config.ts"
import { cheapPass, count, failedLines } from "./eval.ts"
import { acceptHeld, dropGold, goldFile, holdingGold, LockError, readGold, today, unignored, type Accepted, type Held, type Overridden, type Verdict } from "./gold.ts"
import { booksOf, canPass, judgesOf, judgeUnits, type Judged, type Pair, type Ready } from "./judging.ts"
import { heldRules, heldShareOf } from "./held.ts"
import { whileJudging } from "./lock.ts"
import { roundBudget, roundsUsed } from "./rounds.ts"
import { drawUnits, type Result } from "./run.ts"
import { changedScope, matches, selectUnits } from "./select.ts"
import { breakText, cardDigest, type Cheap } from "./stages.ts"
import type { Judge, Unit } from "./types.ts"
import { faultText } from "./fault.ts"
import { blocks, fromBefore, noteOf } from "./tally.ts"

export type AcceptOptions = {
  readonly units: readonly string[]
  readonly all: boolean
  readonly changed?: boolean
  readonly base?: string
  readonly look?: string
  readonly case?: string
  readonly by?: string
  readonly images: boolean
}

export type Reason = Overridden & { readonly unit: string }

const findingsCell = (result: Result): string[] =>
  result.findings.length === 0 ? [] : [`${count(result.findings.length, "finding")}: ${[...new Set(result.findings.map((finding) => finding.code))].join(", ")}`]

export const reservedBy = new Set(["judges", "no judge"])

const where = (result: { look: string; case?: string }) => ({ look: result.look, ...(result.case === undefined ? {} : { case: result.case }) })

const cheapReasons = (cheap: Extract<Cheap, { status: "failed" }>): Reason[] => {
  const reason = cheap.stage === "findings" ? "finding" : cheap.stage === "measures" ? "measure" : cheap.stage
  return [
    ...cheap.problems.map((detail) => ({ unit: cheap.unit.id, reason, detail })),
    ...cheap.looks.flatMap((look) =>
      [
        ...(look.error === undefined ? [] : [look.error]),
        ...(look.findings ?? []).map((finding) => `${finding.code}  ${finding.message}`),
        ...(look.breaks ?? []).map(breakText),
      ].map((detail) => ({ unit: cheap.unit.id, reason, ...where(look), detail })),
    ),
  ]
}

const reasonOfState = { no: "no", provisional: "one vendor", unanswered: "unanswered" } as const

const saidBy = (given: Pair["answers"][number]): string => {
  const answer = given.answer
  if (answer === undefined) return `${given.judge} no answer`
  const word = answer.fault !== undefined ? `no: ${faultText(answer.fault)}` : noteOf(answer) !== undefined ? "no, a note" : answer.answer
  return `${given.judge} (${given.vendor}) ${word}`
}

const pairDetail = (pair: Pair): string =>
  `${pair.rule}: ${pair.answers.map(saidBy).join(", ")}${pair.answers
    .filter((given) => blocks(given.answer))
    .slice(0, 1)
    .map((given) => `; "${given.answer?.evidence ?? ""}"`)
    .join("")}`

const pairReasons = (pairs: readonly Pair[], hidden: (pair: Pair) => ReadonlySet<string> | undefined): Reason[] =>
  pairs.flatMap((pair) => {
    if (pair.state === "pass") return []
    const loop = hidden(pair)
    if (loop === undefined) return [{ unit: pair.unit, reason: reasonOfState[pair.state], ...where(pair), detail: pairDetail(pair) }]
    return [{ unit: pair.unit, reason: "held", ...where(pair), detail: pairDetail({ ...pair, answers: pair.answers.filter((given) => !loop.has(given.judge)) }) }]
  })

const shownReasons = (reasons: readonly Reason[]): Reason[] => {
  const unanswered = Map.groupBy(
    reasons.filter((reason) => reason.reason === "unanswered"),
    (reason) => reason.unit,
  )
  return [
    ...reasons.filter((reason) => reason.reason !== "unanswered"),
    ...[...unanswered].map(([unit, each]) => ({ unit, reason: "unanswered", detail: `${count(each.length, "pair")} have no answer from every judge; see the judge lines below` })),
  ]
}

export const configWarning = (judges: readonly Judge[], minVendors: number): string | undefined => {
  if (judges.length === 0) return undefined
  const parts = [
    ...(judges.some((judge) => judge.loop === true) ? [] : ["no judge is marked loop: true, so the judges eval asks in the loop are the judges accept asks"]),
    ...(minVendors === 1 ? ["minVendors is 1, so one vendor's yes passes a rule"] : []),
  ]
  return parts.length === 0 ? undefined : `${parts.join("; ")}; the gold records it`
}

type Plan = { readonly unit: Unit; readonly cheap: Cheap; readonly file: string }

const verdictsOf = (results: readonly Result[], overrode?: readonly Overridden[]): Verdict[] =>
  results.map((result) => {
    const mine = overrode?.filter((reason) => reason.look === undefined || (reason.look === result.look && reason.case === result.case))
    return {
      look: { id: result.look, ...(result.case === undefined ? {} : { case: result.case }) },
      data: result.status === "gone" ? undefined : result.digest,
      findings: result.findings,
      ...(mine === undefined ? {} : { overrode: mine }),
    }
  })

type Answers = Record<string, Record<string, Record<string, Book["answers"][string][string][string]>>>

const settleAnswers = (context: Context, plan: Plan, relied: Book | undefined, drawn: ReadonlySet<string>, everyLook: boolean, held: Held): void => {
  if (plan.cheap.status === "no card") return
  const card = plan.cheap.card
  const { root } = context.project
  const rules = new Set<string>(card === undefined ? [] : card.rules.map((rule) => ruleKey(card, rule)))
  updateBook(plan.file, plan.unit.id, root, (book): Book | undefined => {
    const gold = readGold(plan.file, plan.unit.id, root)
    const inGold = new Set<string>([...Object.values(gold?.looks ?? {}), ...Object.values(gold?.cases ?? {}).flatMap((looks) => Object.values(looks))].map((look) => look.data))
    const answers: Answers = {}
    let changed = false
    for (const [judge, looks] of Object.entries(book.answers)) {
      for (const [look, kept] of Object.entries(looks)) {
        for (const [rule, stored] of Object.entries(kept)) {
          if (rules.has(rule) && (!everyLook || inGold.has(look) || drawn.has(look))) ((answers[judge] ??= {})[look] ??= {})[rule] = stored
          else changed = true
        }
      }
    }
    for (const [judge, looks] of Object.entries(relied?.answers ?? {})) {
      for (const [look, kept] of Object.entries(looks)) {
        if (!drawn.has(look) || !inGold.has(look)) continue
        for (const [rule, stored] of Object.entries(kept)) {
          if (!rules.has(rule) || answers[judge]?.[look]?.[rule] !== undefined) continue
          ;((answers[judge] ??= {})[look] ??= {})[rule] = stored
          changed = true
        }
      }
    }
    return changed ? { ...book, round: Math.max(book.round, relied?.round ?? 0), answers } : undefined
  }, held)
}

export const gatedAccept = async (context: Context, options: AcceptOptions): Promise<number> => {
  const changedOnly = options.changed === true
  if (options.units.length === 0 && !options.all && !changedOnly) {
    throw new SetupError("accept needs unit ids or globs, --changed or --all; run `skiair check` to see what changed")
  }
  const by = options.by
  if (by !== undefined && (by.trim() === "" || reservedBy.has(by.trim()))) {
    throw new SetupError(`--by takes the name of the person who decides, not ${JSON.stringify(by)}`)
  }
  const { project } = context
  const { root, config } = project
  const { judges, minVendors } = judgesOf(context)
  if (by === undefined) canPass(configName(project), judges, minVendors)
  const share = heldShareOf(config, configName(project))
  const every = await allUnits(project)
  const lost = options.units.length > 0 || options.all ? strays(project, every) : []
  const narrowed = options.look !== undefined || options.case !== undefined
  const dropping = narrowed ? [] : lost.filter((stray) => options.units.includes(stray.unit))
  const patterns = options.all ? [] : options.units.filter((pattern) => !dropping.some((stray) => stray.unit === pattern) || every.some((unit) => matches(pattern, unit.id)))
  const chosen = options.units.length > 0 && patterns.length === 0 ? [] : selectUnits(every, patterns)
  const units = changedOnly ? (await changedScope(project, every, chosen, options.base ?? "HEAD", "accept")).units : chosen
  const only = { ...(options.look === undefined ? {} : { look: options.look }), ...(options.case === undefined ? {} : { case: options.case }) }
  const warnings = new Set<string>()
  const checked = units.length === 0 ? [] : await cheapPass(context, { units: [], changed: false, base: "HEAD", ...only }, warnings, { images: options.images }, units)
  const plans: Plan[] = checked.map((cheap) => ({ unit: cheap.unit, cheap, file: goldFile(root, config.adapter, cheap.unit) }))
  const note = plans[0] === undefined ? undefined : unignored(root, plans[0].file)
  if (note !== undefined) warnings.add(note)
  const reasons: Reason[] = checked.flatMap((cheap) => (cheap.status === "failed" && cheap.stage !== "draw" ? cheapReasons(cheap) : []))
  const ready = checked.filter((cheap): cheap is Ready => cheap.status === "ready")
  const warning = configWarning(judges, minVendors)
  if (warning !== undefined && ready.length > 0) warnings.add(warning)
  const judgeable: Ready[] = []
  for (const each of ready) {
    const gold = readGold(goldFile(root, config.adapter, each.unit), each.unit.id, root)
    if (narrowed && gold !== undefined && gold.card !== cardDigest(each.card)) {
      reasons.push({ unit: each.unit.id, reason: "card", detail: `the card changed since the gold, so every look is judged again: skiair accept ${quoted([each.unit.id])}` })
    } else if (judges.length > 0 && each.card.rules.length === 0) {
      reasons.push({ unit: each.unit.id, reason: "card", detail: "the card has no rules, so no judge can pass it; give the card rules, or remove the card" })
    } else if (judges.length > 0 && each.asks.length > 0) judgeable.push(each)
  }
  const judged: Judged | undefined =
    judgeable.length === 0 ? undefined : await judgeUnits(context, judgeable, { judges, minVendors }, only, warnings)
  const books = judged?.books ?? booksOf(context, judgeable)
  if (judged !== undefined) {
    const spent = new Set(judged.spent.map((unit) => unit.id))
    reasons.push(
      ...judged.spent.map((unit) => ({
        unit: unit.id,
        reason: "rounds",
        detail: `${String(roundBudget)} judge rounds used since its gold, eval and accept alike, so no judge was asked; a person decides now: skiair accept ${quoted([unit.id])} --by <name>`,
      })),
    )
    const held = new Map(judgeable.map((each) => [each.unit.id, heldRules(each.asks, share)] as const))
    const loop = new Set(judges.filter((judge) => judge.loop === true).map((judge) => judge.id))
    reasons.push(...pairReasons(judged.pairs.filter((pair) => !spent.has(pair.unit)), (pair) => (held.get(pair.unit)?.has(pair.rule) === true ? loop : undefined)))
    reasons.push(...judged.unpainted.map((unit) => ({ unit, reason: "no image", detail: "the adapter draws no image, so no judge can see it" })))
  }
  const refusedIds = [...new Set(reasons.map((reason) => reason.unit))]
  const settling = narrowed ? plans.filter((plan) => plan.cheap.status !== "no card" && (by !== undefined || !refusedIds.includes(plan.unit.id))).map((plan) => plan.unit) : []
  const everyLook = new Map(
    settling.length === 0
      ? []
      : (
          await drawUnits(project, settling, {
            want: { data: false, images: "none" },
            warn: (line) => warnings.add(line),
            ...(context.jobs === undefined ? {} : { jobs: context.jobs }),
            ...(context.crew === undefined ? {} : { crew: context.crew }),
          })
        ).map((sheet) => [sheet.unit, sheet.results] as const),
  )
  const at = today(context.now())
  const accepted: Result[] = []
  const failed: Result[] = []
  const recorded: string[] = []
  let files = 0
  for (const plan of plans) {
    const refused = refusedIds.includes(plan.unit.id)
    if (refused && by === undefined) continue
    const errors = plan.cheap.all.filter((result) => result.status === "error")
    if (errors.length > 0) {
      failed.push(...errors)
      continue
    }
    const card = plan.cheap.status === "no card" ? undefined : plan.cheap.card
    const gold = readGold(plan.file, plan.unit.id, root)
    const judgedUnit = judgeable.some((each) => each.unit === plan.unit)
    const book = judgedUnit ? (books.get(plan.unit) as Book) : undefined
    const latest = book === undefined ? undefined : booksOf(context, [plan.cheap as Ready]).get(plan.unit)
    const override = refused && by !== undefined ? reasons.filter((reason) => reason.unit === plan.unit.id).map(({ unit: _unit, ...rest }) => rest) : undefined
    const unchanged = override === undefined && plan.cheap.all.every((result) => result.status === "same") && gold?.card === (card === undefined ? undefined : cardDigest(card))
    if (unchanged) continue
    const record: Accepted = {
      ...(card === undefined ? {} : { card: cardDigest(card) }),
      ...(latest === undefined ? {} : { rounds: roundsUsed(latest, plan.file, plan.unit.id, root), round: latest.round }),
      ...(warning === undefined || !judgedUnit ? {} : { warnings: [warning] }),
    }
    const lookBy = by ?? (judgedUnit ? "judges" : "no judge")
    try {
      const write = (): void =>
        holdingGold(plan.file, (held) => {
          if (acceptHeld(held, plan.unit.id, verdictsOf(plan.cheap.all, override), lookBy, at, root, record)) files++
          if (card === undefined) return
          const now = [...plan.cheap.all, ...(everyLook.get(plan.unit) ?? [])]
          const whole = !narrowed || (everyLook.has(plan.unit) && now.every((result) => result.status !== "error"))
          settleAnswers(context, plan, book, new Set<string>(now.flatMap((result) => (result.digest === undefined ? [] : [result.digest]))), whole, held)
        })
      if (card === undefined) write()
      else await whileJudging([plan.file], async () => write())
      accepted.push(...plan.cheap.all.filter((result) => result.status !== "same"))
      if (override !== undefined) recorded.push(shownPath(root, plan.file))
    } catch (error) {
      failed.push({ unit: plan.unit, look: "*", status: "error", findings: [], error: error instanceof Error ? error.message : String(error), fault: error instanceof LockError ? "lock" : "gold" })
    }
  }
  for (const stray of dropping) {
    dropGold(root, stray.file)
    files++
    accepted.push(...stray.results)
  }
  const kept = options.all ? lost : lost.filter((stray) => !dropping.includes(stray) && options.units.some((pattern) => pattern !== stray.unit && matches(pattern, stray.unit)))
  const unjudged = checked.filter((cheap) => cheap.status === "no card").map((cheap) => cheap.unit.id)
  const judgedIds = judgeable.map((each) => each.unit.id).filter((id) => !refusedIds.includes(id))
  const shown = shownReasons(reasons)
  const hiddenOf = new Map(judgeable.map((each) => [each.unit.id, heldRules(each.asks, share)] as const))
  const noted = new Map<string, number>()
  const older = new Map<string, number>()
  for (const pair of judged?.pairs ?? []) {
    if (hiddenOf.get(pair.unit)?.has(pair.rule) === true) continue
    const notes = pair.answers.filter((given) => noteOf(given.answer) !== undefined).length
    if (notes > 0) noted.set(pair.unit, (noted.get(pair.unit) ?? 0) + notes)
    const before = pair.answers.filter((given) => fromBefore(given.answer)).length
    if (before > 0) older.set(pair.unit, (older.get(pair.unit) ?? 0) + before)
  }
  const verb = by === undefined ? "refused" : "overridden"
  emit(
    context,
    {
      refused: by === undefined ? reasons : [],
      overridden: by === undefined ? [] : reasons.map((reason) => ({ ...reason, by })),
      judged: judgedIds,
      unjudged: judges.length === 0 ? [] : unjudged,
      judges: judged?.reports ?? [],
      accepted: order(accepted).map(plain),
      failed: order(failed).map(plain),
      files,
      ...(kept.length === 0 ? {} : { kept: kept.map((stray) => shownPath(root, stray.file)) }),
    },
    () => [
      ...columns(shown.map((reason) => [verb, reason.unit, reason.reason, [reason.look ?? "", reason.case ?? ""].filter((part) => part !== "").join(" "), reason.detail])),
      ...(judged === undefined ? [] : failedLines(judged, "accept")),
      ...(recorded.length === 0 ? [] : [`overridden by ${by ?? ""}, recorded in ${recorded.join(", ")}`]),
      ...judgedIds.map((id) => {
        const notes = noted.get(id) ?? 0
        const before = older.get(id) ?? 0
        const kept = `; ${count(notes, "objection")} kept as ${notes === 1 ? "a note" : "notes"}`
        if (before === 0) return `judged  ${id}  every rule passed with ${String(minVendors)} vendors or more${notes === 0 ? "" : `${kept}: skiair eval ${quoted([id])}`}`
        return `judged  ${id}  every rule passed with ${String(minVendors)} vendors or more${kept}, ${String(before)} of them stored before 0.4.0 with no fault kind, when a no blocked; to have them judged again: skiair eval ${quoted([id])} --reask-notes`
      }),
      ...(judges.length === 0 ? [] : unjudged.map((id) => `${id}  no card, so no judgment was made`)),
      ...columns(order(accepted).map((result) => [result.status === "gone" ? "dropped" : "accepted", result.unit.id, ...named(result), ...findingsCell(result)])),
      ...columns(order(failed).map((result) => ["error", result.unit.id, ...named(result), result.error ?? ""])),
      ...(units.length === 0 && dropping.length === 0 && kept.length === 0
        ? [`no unit changed since ${options.base ?? "HEAD"}, so nothing was accepted; run \`skiair check\` to see every unit`]
        : [`${String(accepted.length)} looks accepted, ${String(files)} gold files written`]),
      ...kept.map((stray) => strayLine(project, stray)),
      ...fixLines(failed, (ids) => `accept ${quoted(ids)}`),
      ...(by !== undefined || refusedIds.length === 0
        ? []
        : [`fix them, then run: skiair eval ${quoted(refusedIds)}; or, as the person who decides: skiair accept ${quoted(refusedIds)} --by <name>`]),
    ],
    warnings,
  )
  return (by === undefined && refusedIds.length > 0) || failed.length > 0 || kept.length > 0 ? 1 : 0
}
