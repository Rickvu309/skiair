import { rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { shownPath } from "./files.ts"
import { baseSide, likelyDrawn, lookKey, resolveBase, goldsAt, startBase } from "./base.ts"
import { defaultMaxImages } from "./batch.ts"
import { cachedImage } from "./cache.ts"
import { parseCard } from "./card.ts"
import { allUnits, columns, drawn, emit, quoted, type Context } from "./commands.ts"
import { configName, SetupError } from "./config.ts"
import { asked, evidenceProblems, frozenDir, sha, tampered, writeImages, type Hashes } from "./frozen.ts"
import { judgesOf } from "./judging.ts"
import { defaultPlants } from "./plants.ts"
import { decodePng, encodePng } from "./png.ts"
import { nextSeed, seeded, shuffled, type Random } from "./rand.ts"
import type { Only, Result } from "./run.ts"
import { selectUnits } from "./select.ts"
import type { Judge, PairAsk, PairBatch, Pick, Picks, Plant, Unit } from "./types.ts"

export type CompareOptions = Only & { readonly units: readonly string[]; readonly base: string; readonly seed: number }

type Side = "left" | "right"
type Look = { readonly key: string; readonly unit: Unit; readonly look: string; readonly case?: string; readonly question: string; readonly fresh: Uint8Array; readonly old: Uint8Array }
type Entry =
  | { readonly kind: "look"; readonly look: Look; readonly newOn: Side }
  | { readonly kind: "plant"; readonly plant: string; readonly goodOn: Side; readonly question: string; readonly good: Uint8Array; readonly bad: Uint8Array }
type Vote = "new" | "base" | "same"
type Cast = { readonly vote: Vote; readonly evidence: string }
type Attempt = { readonly entries: readonly Entry[]; readonly picks?: Picks; readonly problems: readonly string[]; readonly missed: readonly string[] }
type Ran = { readonly judge: string; readonly order: 1 | 2; readonly batch: number; readonly attempts: readonly Attempt[]; readonly dropped: boolean }

export type Verdict = "better" | "same" | "worse" | "undecided"

const other = (side: Side): Side => (side === "left" ? "right" : "left")

const pixelsOf = (png: Uint8Array, what: string) => {
  try {
    return decodePng(png)
  } catch (error) {
    throw new SetupError(`${what} is not a PNG skiair can read (${error instanceof Error ? error.message : String(error)}); compare reads 8-bit PNGs, so have image() return one`)
  }
}

const samePixels = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(pixelsOf(a, "a plant").rgba).equals(Buffer.from(pixelsOf(b, "a plant").rgba))

export const shown = (png: Uint8Array, seed: number, what: string): Uint8Array => {
  const pixels = pixelsOf(png, what)
  const random = seeded(seed)
  const rgba = new Uint8Array(pixels.rgba)
  for (let at = 0; at < rgba.length; at++) {
    if (at % 4 === 3) continue
    const step = Math.floor(random() * 3) - 1
    rgba[at] = Math.min(255, Math.max(0, (rgba[at] ?? 0) + step))
  }
  return encodePng({ ...pixels, rgba })
}

const questionOf = (context: Context, unit: Unit): string => {
  const job = parseCard(unit, context.project.config.adapter.card?.(unit))?.job
  return job === undefined ? "Which version is the better design?" : `Which version does this job better? ${job}`
}

const plantsFor = (looks: readonly Look[], plants: readonly Plant[], random: Random): Entry[] => {
  const made: Entry[] = []
  const start = random() < 0.5 ? 0 : 1
  const sides = shuffled(
    plants.map((_, index) => (index % 2 === start ? "left" : "right") as Side),
    random,
  )
  const from = random() < 0.5 ? 0 : 1
  for (const [index, plant] of plants.entries()) {
    const source = looks[Math.floor(random() * looks.length)] as Look
    const good = (index + from) % 2 === 0 ? source.old : source.fresh
    const bad = plant.damage(good, nextSeed(random))
    if (samePixels(good, bad)) continue
    made.push({ kind: "plant", plant: plant.id, goodOn: sides[index] as Side, question: source.question, good, bad })
  }
  return made
}

const pairName = (index: number, total: number): string => `pair-${String(index + 1).padStart(String(total).length, "0")}`

const sidesOf = (entry: Entry): { left: Uint8Array; right: Uint8Array; what: string } =>
  entry.kind === "look"
    ? {
        left: entry.newOn === "left" ? entry.look.fresh : entry.look.old,
        right: entry.newOn === "left" ? entry.look.old : entry.look.fresh,
        what: `the image() of ${entry.look.unit.id} ${entry.look.look}`,
      }
    : { left: entry.goodOn === "left" ? entry.good : entry.bad, right: entry.goodOn === "left" ? entry.bad : entry.good, what: `plant ${entry.plant}` }

const brief = (pairs: readonly PairAsk[]): string =>
  [
    `# ${String(pairs.length)} answers expected`,
    "",
    "Each pair below is two PNG files in images/, a left one and a right one. They are two versions of the same thing. Do not change them.",
    "",
    'Return JSON shaped as {"<pair>": {"pick": "left" | "right" | "same", "evidence": "<what you see>"}}, one answer per pair.',
    "",
    '- Pick the version that does its job better. Say "same" only when neither is better.',
    "- Evidence is at least five words about what differs between the two images. Never repeat evidence word for word across pairs.",
    "",
    "| pair | left | right | question |",
    "| --- | --- | --- | --- |",
    ...pairs.map((pair) => `| ${pair.pair} | ${pair.left}.png | ${pair.right}.png | ${pair.question.replaceAll("|", "\\|").replaceAll("\n", " ")} |`),
    "",
  ].join("\n")

const freezePairs = (entries: readonly Entry[], random: Random): { batch: PairBatch; hashes: Hashes } => {
  const dir = frozenDir("compare")
  const images: [string, Uint8Array][] = []
  const seen = new Set<string>()
  const pairs = entries.map((entry, index): PairAsk => {
    const pair = pairName(index, entries.length)
    const sides = sidesOf(entry)
    for (const side of ["left", "right"] as const) {
      let bytes = shown(sides[side], nextSeed(random), sides.what)
      while (seen.has(sha(bytes))) bytes = shown(sides[side], nextSeed(random), sides.what)
      seen.add(sha(bytes))
      images.push([`${pair}-${side}`, bytes])
    }
    return { pair, left: `${pair}-left`, right: `${pair}-right`, question: entry.kind === "look" ? entry.look.question : entry.question }
  })
  const hashes = writeImages(dir, images)
  const text = brief(pairs)
  writeFileSync(path.join(dir, "brief.md"), text)
  writeFileSync(path.join(dir, "pairs.json"), `${JSON.stringify(pairs, null, 2)}\n`)
  return { batch: { dir, brief: text, pairs }, hashes }
}

const picks = new Set(["left", "right", "same"])

const pickProblems = (pairs: readonly PairAsk[], given: unknown): string[] => {
  if (typeof given !== "object" || given === null) return ["the judge returned no answers object"]
  const problems: string[] = []
  const evidence: { where: string; group: string; evidence: unknown }[] = []
  for (const pair of pairs) {
    const answer = (given as Record<string, Partial<Pick> | undefined>)[pair.pair]
    if (answer === undefined) {
      problems.push(`${pair.pair}: no answer`)
      continue
    }
    if (typeof answer.pick !== "string" || !picks.has(answer.pick)) problems.push(`${pair.pair}: pick must be left, right or same, not ${JSON.stringify(answer.pick)}`)
    evidence.push({ where: pair.pair, group: pair.pair, evidence: answer.evidence })
  }
  return [...problems, ...evidenceProblems(evidence)]
}

const attempt = async (judge: Judge, looks: readonly Look[], sides: ReadonlyMap<string, Side>, plants: readonly Plant[], seed: number): Promise<Attempt> => {
  const random = seeded(seed)
  const entries = shuffled<Entry>(
    [...looks.map((look): Entry => ({ kind: "look", look, newOn: sides.get(look.key) as Side })), ...plantsFor(looks, plants, random)],
    random,
  )
  const frozen = freezePairs(entries, random)
  const answer = await asked(() => (judge.compare as NonNullable<Judge["compare"]>)(frozen.batch))
  const problems = "problems" in answer ? answer.problems : [...tampered(frozen.hashes), ...pickProblems(frozen.batch.pairs, answer.given)]
  rmSync(frozen.batch.dir, { recursive: true, force: true })
  if (problems.length > 0 || !("given" in answer)) return { entries, problems, missed: [] }
  const missed = entries.flatMap((entry, index) => (entry.kind === "plant" && answer.given[pairName(index, entries.length)]?.pick !== entry.goodOn ? [entry.plant] : []))
  return { entries, picks: answer.given, problems: [], missed }
}

const castsOf = (ran: Ran): Map<string, Cast> => {
  const last = ran.attempts.at(-1) as Attempt
  const casts = new Map<string, Cast>()
  if (ran.dropped || last.picks === undefined) return casts
  last.entries.forEach((entry, index) => {
    if (entry.kind !== "look") return
    const pick = last.picks?.[pairName(index, last.entries.length)]
    if (pick === undefined) return
    casts.set(entry.look.key, { vote: pick.pick === "same" ? "same" : pick.pick === entry.newOn ? "new" : "base", evidence: pick.evidence })
  })
  return casts
}

const verdictOfVote: Readonly<Record<Vote, Verdict>> = { new: "better", base: "worse", same: "same" }

export const verdictOf = (held: readonly { readonly vendor: string; readonly vote: Vote }[], minVendors: number): { verdict: Verdict; why?: string } => {
  const votes = new Set(held.map((each) => each.vote))
  if (votes.size > 1) return { verdict: "undecided", why: "the judges disagree" }
  const vendors = new Set(held.map((each) => each.vendor)).size
  const [vote] = [...votes]
  if (vote === undefined) return { verdict: "undecided", why: "no vote held in both orders" }
  if (vendors < minVendors) return { verdict: "undecided", why: `${String(vendors)} of the ${String(minVendors)} vendors needed agree` }
  return { verdict: verdictOfVote[vote] }
}

const chunks = <T>(items: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, index * size + size))

export const compareUnits = async (context: Context, options: CompareOptions): Promise<number> => {
  if (options.units.length === 0) throw new SetupError("compare needs unit ids or globs; run `skiair check` to see what changed")
  const { project } = context
  const { minVendors } = judgesOf(context)
  const judges = judgesOf(context).judges.filter((judge) => typeof judge.compare === "function")
  if (judges.length === 0) throw new SetupError(`compare needs a judge with a compare function in ${configName(project)}`)
  const vendors = new Set(judges.map((judge) => judge.vendor)).size
  if (vendors < minVendors) throw new SetupError(`compare needs judges from ${String(minVendors)} vendors with a compare function, as accept does; ${configName(project)} has ${String(vendors)}`)
  const plants = project.config.plants ?? defaultPlants
  const sha256 = resolveBase(project.root, options.base)
  const units = selectUnits(await allUnits(project), options.units)
  const only = { ...(options.look === undefined ? {} : { look: options.look }), ...(options.case === undefined ? {} : { case: options.case }) }
  const warnings = new Set<string>()
  const golds = goldsAt(project, sha256, units)
  let scratch = likelyDrawn(project, golds) ? startBase(project, context.cwd, sha256) : undefined
  let base: Awaited<ReturnType<typeof baseSide>>
  let everyLook: Result[]
  try {
    everyLook = (await drawn(context, units, only, { data: false, images: "none" }, warnings)).flatMap((sheet) => sheet.results)
    base = await baseSide(project, golds, () => (scratch ??= startBase(project, context.cwd, sha256)), units, everyLook.filter((result) => result.digest !== undefined), warnings)
  } finally {
    await scratch?.close()
  }
  const broken = everyLook.filter((result) => result.status === "error")
  const fresh = everyLook.filter((result) => result.digest !== undefined)
  const failedBase = base.problems.length > 0
  const changed = fresh.filter((result) => {
    const old = base.looks.get(lookKey(result.unit.id, result.look, result.case))
    return old !== undefined && old.digest !== result.digest
  })
  const missingImages = changed.filter((result) => cachedImage(project.root, result.digest as NonNullable<Result["digest"]>) === undefined)
  const painted = new Map<string, Uint8Array>()
  if (missingImages.length > 0) {
    const wanted = new Set(missingImages.map((result) => lookKey(result.unit.id, result.look, result.case)))
    const sheets = await drawn(context, [...new Set(missingImages.map((result) => result.unit))], { ...only }, { data: false, images: "all" }, warnings)
    for (const result of sheets.flatMap((sheet) => sheet.results)) {
      const key = lookKey(result.unit.id, result.look, result.case)
      if (wanted.has(key) && result.image !== undefined) painted.set(key, result.image)
    }
  }
  const looks: Look[] = []
  const unpainted: string[] = []
  for (const result of changed) {
    const key = lookKey(result.unit.id, result.look, result.case)
    const freshImage = painted.get(key) ?? cachedImage(project.root, result.digest as NonNullable<Result["digest"]>)
    const oldImage = base.looks.get(key)?.image
    if (freshImage === undefined || oldImage === undefined) {
      unpainted.push(key)
      continue
    }
    pixelsOf(freshImage, `the image() of ${result.unit.id} ${result.look}`)
    pixelsOf(oldImage, `the base image() of ${result.unit.id} ${result.look}`)
    looks.push({ key, unit: result.unit, look: result.look, ...(result.case === undefined ? {} : { case: result.case }), question: questionOf(context, result.unit), fresh: freshImage, old: oldImage })
  }
  const random = seeded(options.seed)
  const sides = new Map(looks.map((look) => [look.key, (random() < 0.5 ? "left" : "right") as Side] as const))
  const swapped = new Map([...sides].map(([key, side]) => [key, other(side)] as const))
  const runs = await Promise.all(
    judges.map(async (judge): Promise<Ran[]> => {
      const size = Math.max(1, Math.floor((judge.maxImages ?? defaultMaxImages) / 2) - plants.length)
      const ran: Ran[] = []
      for (const order of [1, 2] as const) {
        for (const [index, chunk] of chunks(looks, size).entries()) {
          const seed = nextSeed(seeded(options.seed + order * 7919 + index))
          const first = await attempt(judge, chunk, order === 1 ? sides : swapped, plants, seed)
          const failed = (each: Attempt): boolean => each.problems.length > 0 || each.missed.length > 0
          const attempts = failed(first) ? [first, await attempt(judge, chunk, order === 1 ? sides : swapped, plants, nextSeed(seeded(seed)))] : [first]
          ran.push({ judge: judge.id, order, batch: index + 1, attempts, dropped: failed(attempts.at(-1) as Attempt) })
        }
      }
      return ran
    }),
  )
  const all = runs.flat()
  const casts = new Map(judges.map((judge) => [judge.id, { 1: new Map<string, Cast>(), 2: new Map<string, Cast>() }] as const))
  for (const ran of all) for (const [key, cast] of castsOf(ran)) casts.get(ran.judge)?.[ran.order].set(key, cast)
  const nameOf = (result: Result) => ({ unit: result.unit.id, look: result.look, ...(result.case === undefined ? {} : { case: result.case }) })
  const brokenRows = broken.map((result) => ({ ...nameOf(result), verdict: "error" as const, note: `could not be drawn: ${result.error ?? ""}` }))
  const freshRows = fresh.map((result) => {
    const key = lookKey(result.unit.id, result.look, result.case)
    const name = nameOf(result)
    const old = base.looks.get(key)
    const failedThere = base.errors.get(key)
    if (old === undefined && failedThere !== undefined) return { ...name, verdict: "error" as const, note: `could not be drawn at the base: ${failedThere}` }
    if (old === undefined && failedBase) return { ...name, verdict: "error" as const, note: "the base could not be drawn; see the reason below" }
    if (old === undefined) return { ...name, verdict: "new" as const, note: "the base commit does not draw it, so there is nothing to compare" }
    if (old.digest === result.digest) return { ...name, verdict: "same" as const, note: "equal data, not sent" }
    if (unpainted.includes(key)) return { ...name, verdict: "undecided" as const, note: "no image on one side; give the adapter's drawings an image()" }
    const votes = { new: 0, base: 0, same: 0 }
    let split = 0
    const held: { judge: string; vendor: string; vote: Vote; evidence: string }[] = []
    for (const judge of judges) {
      const one = casts.get(judge.id)?.[1].get(key)
      const two = casts.get(judge.id)?.[2].get(key)
      if (one === undefined || two === undefined) continue
      if (one.vote !== two.vote) {
        split++
        continue
      }
      votes[one.vote]++
      held.push({ judge: judge.id, vendor: judge.vendor, vote: one.vote, evidence: one.evidence })
    }
    const decided = verdictOf(held, minVendors)
    return { ...name, verdict: decided.verdict, ...(decided.why === undefined ? {} : { why: decided.why }), votes, split, evidence: held }
  })
  const rows = [...brokenRows, ...freshRows]
  const plantScores = judges.map((judge) => {
    const mine = all.filter((ran) => ran.judge === judge.id)
    const shownPlants = mine.flatMap((ran) => ran.attempts.flatMap((each) => (each.picks === undefined ? [] : each.entries.filter((entry) => entry.kind === "plant"))))
    const missed = mine.flatMap((ran) => ran.attempts.flatMap((each) => each.missed))
    return {
      judge: judge.id,
      vendor: judge.vendor,
      right: shownPlants.length - missed.length,
      of: shownPlants.length,
      missed,
      dropped: mine.filter((ran) => ran.dropped).map((ran) => ({ order: ran.order, batch: ran.batch, problems: ran.attempts.at(-1)?.problems ?? [] })),
    }
  })
  const tally = (verdict: string): number => rows.filter((row) => row.verdict === verdict).length
  const worse = rows.filter((row) => row.verdict === "worse")
  const undecided = rows.filter((row) => row.verdict === "undecided")
  const errors = rows.filter((row) => row.verdict === "error")
  emit(
    context,
    { base: { ref: options.base, sha: sha256, cached: base.cached, drawn: base.drawn, problems: base.problems }, seed: options.seed, looks: rows, plants: plantScores },
    () => [
      ...columns(
        rows.map((row) => [
          row.unit,
          [row.look, ...(row.case === undefined ? [] : [row.case])].join(" "),
          row.verdict,
          "votes" in row
            ? `votes: new ${String(row.votes.new)}, base ${String(row.votes.base)}, same ${String(row.votes.same)}, not held in both orders ${String(row.split)}${"why" in row ? `; ${String(row.why)}` : ""}`
            : row.note,
        ]),
      ),
      ...rows.flatMap((row) => ("evidence" in row ? row.evidence.map((each) => `  ${row.unit} ${row.look}  ${each.judge} (${each.vote}): ${each.evidence}`) : [])),
      ...plantScores.map(
        (score) =>
          `plants  ${score.judge} (${score.vendor})  ${String(score.right)} of ${String(score.of)} right${score.dropped.length === 0 ? "" : `, dropped from ${String(score.dropped.length)} of ${String(all.filter((ran) => ran.judge === score.judge).length)} batches${score.dropped.some((each) => each.problems.length > 0) ? `: ${score.dropped.flatMap((each) => each.problems).slice(0, 3).join("; ")}` : " after missing a plant twice"}`}`,
      ),
      ...base.problems,
      `${String(rows.length)} looks: ${String(tally("better"))} better, ${String(tally("same"))} same, ${String(tally("worse"))} worse, ${String(undecided.length)} undecided, ${String(tally("new"))} new${errors.length === 0 ? "" : `, ${String(errors.length)} not drawn`}; base ${options.base} (${sha256.slice(0, 12)}): ${String(base.cached)} from the cache, ${String(base.drawn)} drawn in a scratch checkout`,
      ...(brokenRows.length === 0 ? [] : [`fix the draw of ${quoted([...new Set(brokenRows.map((row) => row.unit))])}, then run compare again; a look that cannot be drawn is never compared`]),
      ...(errors.length === brokenRows.length
        ? []
        : [`the base at ${options.base} could not be drawn, so nothing was compared there; the base must load ${shownPath(project.root, project.file)} and draw from a plain checkout of that commit`]),
      ...(worse.length === 0 ? [] : [`the new version is worse; see it with: skiair show ${worse[0]?.unit ?? ""} --look ${worse[0]?.look ?? ""} --out <dir>`]),
      ...(undecided.length === 0 ? [] : [`no decision for ${String(undecided.length)} looks; add a judge or run it again: skiair compare ${quoted([...new Set(undecided.map((row) => row.unit))])}`]),
    ],
    warnings,
  )
  return worse.length > 0 || undecided.length > 0 || errors.length > 0 ? 1 : 0
}
