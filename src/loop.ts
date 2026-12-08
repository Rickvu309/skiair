import { configName } from "./config.ts"
import { goldFile, unignored } from "./gold.ts"
import { emit, quoted, type Context } from "./commands.ts"
import { cheapLines, cheapPass, count, judgedLines, plainCheap, type EvalOptions } from "./eval.ts"
import { heldShareOf, splitHeld } from "./held.ts"
import { canPass, judgesOf, judgeUnits, loopJudgesOf, type Ready } from "./judging.ts"
import { roundBudget } from "./rounds.ts"
import type { Cheap } from "./stages.ts"
import { failing } from "./tally.ts"

const lastLine = (failed: boolean, parts: readonly string[]): string[] => {
  if (failed) return parts.filter((part) => part.startsWith("accept will"))
  return parts.length === 0 ? [] : [`not a pass yet: ${parts.join("; ")}`]
}

export const evaluateLoop = async (context: Context, options: EvalOptions): Promise<number> => {
  const { judges, minVendors } = judgesOf(context)
  canPass(configName(context.project), judges, minVendors)
  const share = heldShareOf(context.project.config, configName(context.project))
  const loop = loopJudgesOf(judges)
  const warnings = new Set<string>()
  const checked = await cheapPass(context, options, warnings)
  let heldForAccept = 0
  const shown: Cheap[] = checked.map((cheap) => {
    if (cheap.status !== "ready") return cheap
    const split = splitHeld(cheap.asks, share)
    heldForAccept += split.held.length * cheap.results.length
    return { ...cheap, asks: split.shown }
  })
  const ready = shown.filter((cheap): cheap is Ready => cheap.status === "ready")
  const only = { ...(options.look === undefined ? {} : { look: options.look }), ...(options.case === undefined ? {} : { case: options.case }) }
  const note = loop.length === 0 || ready[0] === undefined ? undefined : unignored(context.project.root, goldFile(context.project.root, context.project.config.adapter, ready[0].unit))
  if (note !== undefined) warnings.add(note)
  const judged = loop.length === 0 || ready.length === 0 ? undefined : await judgeUnits(context, ready, { judges: loop, minVendors, reaskNotes: options.reaskNotes === true }, only, warnings)
  const used = new Map([...(judged?.rounds ?? [])].map(([unit, taken]) => [unit.id, taken.used] as const))
  const spent = (judged?.spent ?? []).map((unit) => unit.id)
  const asks = ready.reduce((sum, each) => sum + each.asks.length, 0)
  const others = judges.filter((judge) => !loop.includes(judge)).map((judge) => judge.id)
  const provisional = judged?.pairs.filter((pair) => pair.state === "provisional") ?? []
  const failed =
    spent.length > 0 ||
    shown.some((cheap) => cheap.status === "failed") ||
    (judged !== undefined &&
      (judged.pairs.some((pair) => failing(pair.state)) || judged.reports.some((report) => report.failed.length > 0) || judged.unpainted.length > 0))
  emit(
    context,
    {
      units: shown.map(plainCheap),
      ...(judged === undefined ? {} : { judges: judged.reports, pairs: judged.pairs, unpainted: judged.unpainted }),
      rounds: Object.fromEntries([...used].map(([unit, round]) => [unit, { used: round, of: roundBudget }])),
      ...(spent.length === 0 ? {} : { askAPerson: spent }),
      ...(heldForAccept === 0 ? {} : { heldForAccept }),
    },
    () => [
      ...cheapLines(shown),
      ...(judged !== undefined
        ? judgedLines(judged)
        : judges.length === 0 && asks > 0
          ? [`no judges in ${configName(context.project)}; add judges to ask the ${count(asks, "rule")}`]
          : []),
      ...[...used].map(([unit, round]) => `${unit}: judge round ${String(round)} of ${String(roundBudget)} since its gold, eval and accept alike`),
      ...spent.map(
        (id) =>
          `${id}: ${String(roundBudget)} judge rounds used since its gold, so no judge was asked; a person decides now: \`skiair eval --sample 5 --by <name> ${quoted([id])}\` in a terminal, then \`skiair accept ${quoted([id])} --by <name>\``,
      ),
      ...lastLine(failed, [
        ...(provisional.length === 0 ? [] : [`${count(provisional.length, "answer")} came from one vendor only; accept needs ${String(minVendors)} vendors${others.length === 0 ? "" : ` and asks ${others.join(", ")} too`}`]),
        ...(heldForAccept === 0 ? [] : [`accept will still ask ${count(heldForAccept, "held question")}`]),
      ]),
    ],
    warnings,
  )
  return failed ? 1 : 0
}
