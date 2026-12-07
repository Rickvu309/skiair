import { rmSync } from "node:fs"
import { answerProblems, freeze, runBatch, type Frozen, type Outcome, type Planned } from "./batch.ts"
import { frozenDir } from "./frozen.ts"
import type { Answer, Answers, Judge } from "./types.ts"

const again = (total: number): string => `refused again after one re-ask of ${String(total)} ${total === 1 ? "answer" : "answers"}:`

const spying = (judge: Judge): { judge: Judge; seen: () => Answers | undefined } => {
  let seen: Answers | undefined
  return {
    judge: {
      ...judge,
      run: async (batch) => {
        seen = await judge.run(batch)
        return seen
      },
    },
    seen: () => seen,
  }
}

const refusedAsks = (frozen: Frozen, problems: readonly string[]): Set<string> => {
  const keys = new Set<string>()
  for (const ask of frozen.batch.asks) {
    const where = `${ask.image} ${ask.rule}:`
    if (problems.some((problem) => problem.startsWith(where))) keys.add(`${ask.image} ${ask.rule}`)
  }
  return keys
}

const subset = (planned: Planned, frozen: Frozen, refused: ReadonlySet<string>): { planned: Planned; from: string[] } => {
  const from: string[] = []
  const pictures = planned.pictures.flatMap((picture, index) => {
    const name = frozen.names[index] as string
    const rules = picture.rules.filter((rule) => refused.has(`${name} ${rule.id}`))
    if (rules.length === 0) return []
    from.push(name)
    return [{ ...picture, rules }]
  })
  return { planned: { pictures }, from }
}

const renamed = (problem: string, names: readonly string[], from: readonly string[]): string => {
  const index = names.findIndex((name) => problem.startsWith(`${name} `))
  return index === -1 ? problem : `${from[index] as string}${problem.slice((names[index] as string).length)}`
}

export const runWithReask = async (judge: Judge, frozen: Frozen, planned: Planned): Promise<Outcome> => {
  const first = spying(judge)
  const outcome = await runBatch(first.judge, frozen)
  const answers = first.seen()
  if ("answers" in outcome || answers === undefined) return outcome
  const refused = refusedAsks(frozen, outcome.problems)
  const whole = outcome.problems.some((problem) => !frozen.batch.asks.some((ask) => problem.startsWith(`${ask.image} ${ask.rule}:`)))
  if (whole || refused.size === 0) return outcome
  const part = subset(planned, frozen, refused)
  const dir = frozenDir("judge")
  const second = freeze(dir, part.planned)
  const retried = await runBatch(judge, second)
  rmSync(dir, { recursive: true, force: true })
  if (!("answers" in retried)) {
    return {
      problems: [
        again(refused.size),
        ...retried.problems.map((problem) => renamed(problem, second.names, part.from)),
      ],
    }
  }
  const merged: Record<string, Record<string, Answer>> = {}
  for (const ask of frozen.batch.asks) {
    const key = `${ask.image} ${ask.rule}`
    const given = refused.has(key)
      ? retried.answers[second.names[part.from.indexOf(ask.image)] as string]?.[ask.rule]
      : answers[ask.image]?.[ask.rule]
    if (given !== undefined) (merged[ask.image] ??= {})[ask.rule] = given
  }
  const problems = answerProblems(frozen.batch.asks, merged)
  return problems.length > 0 ? { problems: [again(refused.size), ...problems] } : { answers: merged, problems: [] }
}
