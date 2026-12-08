import { execFile } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { shownPath } from "./files.ts"
import { cachedData, cachedImage } from "./cache.ts"
import { configName, SetupError, type Project } from "./config.ts"
import { changes } from "./diff.ts"
import type { Crew } from "./crew.ts"
import type { Want } from "./draw.ts"
import { defaultGold, goldEntries, goldFile, goldFiles, goldMarker, sameFindings, strayGold } from "./gold.ts"
import { readBook } from "./answers.ts"
import { faultText } from "./fault.ts"
import { heldRules, heldShareOf } from "./held.ts"
import { ruleKey } from "./shown.ts"
import { noteOf } from "./tally.ts"
import { checkedLooks, drawUnits, type Only, type Result, type Sheet, type Status } from "./run.ts"
import { changedInCheckout, changedScope, selectUnits, type Scope } from "./select.ts"
import { parseCard } from "./card.ts"
import { cardDigest } from "./stages.ts"
import type { Finding, Look, Unit } from "./types.ts"

export type Io = { readonly out: (line: string) => void; readonly err: (line: string) => void }
export type Context = {
  readonly project: Project
  readonly cwd: string
  readonly io: Io
  readonly json: boolean
  readonly now: () => Date
  readonly jobs?: number
  readonly crew?: Crew
  readonly say?: (line: string) => string
}

const shown = 20

const short = (digest: string | undefined): string => (digest === undefined ? "-" : digest.slice(0, 19))

const arg = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)

export const quoted = (ids: readonly string[]): string => ids.map(arg).join(" ")

const value = (item: unknown): string => (item === undefined ? "(none)" : JSON.stringify(item))

export const plain = (result: Result) => ({
  unit: result.unit.id,
  look: result.look,
  ...(result.case === undefined ? {} : { case: result.case }),
  status: result.status,
  ...(result.digest === undefined ? {} : { digest: result.digest }),
  ...(result.gold === undefined ? {} : { gold: result.gold }),
  ...(result.findings.length === 0 ? {} : { findings: result.findings }),
  ...(result.error === undefined ? {} : { error: result.error }),
})

export const emit = (context: Context, data: unknown, lines: () => readonly string[], warnings?: ReadonlySet<string>): void => {
  const warned = [...(warnings ?? [])]
  if (context.json) {
    const object = typeof data === "object" && data !== null && !Array.isArray(data)
    context.io.out(JSON.stringify(object && warned.length > 0 ? { ...data, warnings: warned } : data, null, 2))
  } else for (const line of lines()) context.io.out(context.say?.(line) ?? line)
  for (const line of warned) context.io.err(`warning: ${context.say?.(line) ?? line}`)
}

export const emitList = (context: Context, items: readonly unknown[], lines: () => readonly string[], warnings?: ReadonlySet<string>): void => {
  if (!context.json) return emit(context, items, lines, warnings)
  context.io.out(items.length === 0 ? "[]" : "[")
  items.forEach((item, index) => context.io.out(`${JSON.stringify(item, null, 2).replaceAll(/^/gm, "  ")}${index < items.length - 1 ? "," : ""}`))
  if (items.length > 0) context.io.out("]")
  for (const line of warnings ?? []) context.io.err(`warning: ${context.say?.(line) ?? line}`)
}

export const allUnits = async (project: Project): Promise<readonly Unit[]> => {
  let units: readonly Unit[]
  try {
    units = await project.config.adapter.units()
  } catch (error) {
    throw new SetupError(`the adapter's units() failed: ${error instanceof Error ? error.message : String(error)}; fix it in ${configName(project)}`)
  }
  const seen = new Set<string>()
  for (const unit of units) {
    if (seen.has(unit.id)) throw new SetupError(`the adapter lists unit ${unit.id} twice; unit ids must be unique`)
    seen.add(unit.id)
  }
  goldFiles(project.root, project.config.adapter, units, project.config.gold)
  return units
}

export const columns = (rows: readonly (readonly string[])[]): string[] => {
  const widths = rows.reduce<number[]>((max, row) => row.map((cell, index) => Math.max(max[index] ?? 0, cell.length)), [])
  return rows.map((row) =>
    row
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd(),
  )
}

export const named = (result: Result): string[] => (result.case === undefined ? [result.look] : [result.look, result.case])

const flags = (result: Result): string => ` --look ${arg(result.look)}${result.case === undefined ? "" : ` --case ${arg(result.case)}`}`

const outBase = (out: string, result: Result): string =>
  path.join(out, result.unit.id, ...(result.case === undefined ? [] : [result.case]), result.look)

export const drawn = (context: Context, units: readonly Unit[], only: Only, want: Want, warnings?: Set<string>): Promise<Sheet[]> =>
  drawUnits(context.project, units, {
    only,
    want,
    warn: (line) => warnings?.add(line),
    ...(context.jobs === undefined ? {} : { jobs: context.jobs }),
    ...(context.crew === undefined ? {} : { crew: context.crew }),
  })

const unique = (items: readonly (string | undefined)[]): string[] => [...new Set(items.filter((item) => item !== undefined))]

const results = (sheets: readonly Sheet[]): Result[] => sheets.flatMap((sheet) => sheet.results)

const count = (items: readonly Result[], status: Status): number => items.filter((item) => item.status === status).length

const unitsWith = (items: readonly Result[], statuses: readonly Status[]): string[] => [
  ...new Set(items.filter((item) => statuses.includes(item.status)).map((item) => item.unit.id)),
]

export const list = async (context: Context): Promise<number> => {
  const { adapter } = context.project.config
  const units = await allUnits(context.project)
  const failed: { unit: Unit; error: string }[] = []
  const rows = units.flatMap((unit) => {
    let looks: readonly Look[]
    try {
      looks = adapter.looks(unit)
    } catch (error) {
      failed.push({ unit, error: `looks() failed: ${error instanceof Error ? error.message : String(error)}` })
      return []
    }
    checkedLooks(unit, looks)
    return [{ unit, drawings: looks.length, looks: unique(looks.map((look) => look.id)), cases: unique(looks.map((look) => look.case)) }]
  })
  emit(
    context,
    [
      ...rows.map(({ unit, drawings, looks, cases }) => ({ ...unit, looks, ...(cases.length === 0 ? {} : { cases }), drawings })),
      ...failed.map(({ unit, error }) => ({ ...unit, error })),
    ],
    () => [
      ...columns(
        rows.map(({ unit, looks, cases }) => [unit.id, unit.kind ?? "", looks.join(", "), cases.length === 0 ? "" : `cases: ${cases.join(", ")}`]),
      ),
      ...failed.map(({ unit, error }) => `${unit.id}  error: ${error}`),
      `${String(units.length)} units, ${String(rows.reduce((sum, row) => sum + row.drawings, 0))} drawings`,
      ...(failed.length > 0 ? [`fix the adapter, then run: skiair list`] : []),
    ],
  )
  return failed.length > 0 ? 1 : 0
}

const writeOut = (file: string, content: string | Uint8Array): string => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

const findingLines = (result: Result): string[] =>
  result.findings.map((finding) => `  ${finding.code}  ${finding.message}${finding.at === undefined ? "" : ` (at ${finding.at})`}`)

export type DrawOptions = Only & { readonly units: readonly string[]; readonly out?: string }

export const draw = async (context: Context, options: DrawOptions): Promise<number> => {
  if (options.units.length === 0) throw new SetupError("draw needs a unit id or glob; run `skiair list` to see the units")
  const units = selectUnits(await allUnits(context.project), options.units)
  const out = options.out === undefined ? undefined : path.resolve(options.out)
  const warnings = new Set<string>()
  const found = results(await drawn(context, units, options, { data: true, images: out === undefined ? "none" : "all" }, warnings)).filter(
    (result) => result.status !== "gone",
  )
  const written = new Map<Result, string[]>()
  if (out !== undefined) {
    for (const result of found) {
      if (result.digest === undefined) continue
      const base = outBase(out, result)
      written.set(result, [
        writeOut(`${base}.json`, `${JSON.stringify(result.data, null, 2)}\n`),
        ...(result.image === undefined ? [] : [writeOut(`${base}.png`, result.image)]),
      ])
    }
  }
  emitList(
    context,
    found.map((result) => ({ ...plain(result), ...(result.reads === undefined ? {} : { reads: result.reads }), data: result.data, files: written.get(result) ?? [] })),
    () =>
      found.flatMap((result) => [
        columns([[result.unit.id, ...named(result), short(result.digest), result.status, result.error ?? ""]])[0] ?? "",
        ...findingLines(result),
        ...(result.reads === undefined ? [] : [`  reads ${result.reads.length === 0 ? "no file" : result.reads.join(", ")}`]),
        ...(written.get(result) ?? []).map((file) => `  wrote ${shownPath(context.cwd, file) || file}`),
      ]),
    warnings,
  )
  const failed = unitsWith(found, ["error"])
  if (!context.json) for (const line of fixLines(found, (ids) => `draw ${quoted(ids)}`)) {
      const shown = line.replace(/: skiair (.*)$/, " `skiair $1`")
      context.io.err(context.say?.(shown) ?? shown)
    }
  return failed.length > 0 ? 1 : 0
}

export const fixLines = (found: readonly Result[], command: (ids: readonly string[]) => string): string[] => {
  const gold = unitsWith(found.filter((result) => result.fault === "gold"), ["error"])
  const adapter = unitsWith(found.filter((result) => result.fault === undefined), ["error"])
  return [
    ...(adapter.length > 0 ? [`fix the adapter, then run: skiair ${command(adapter)}`] : []),
    ...(gold.length > 0 ? [`fix the gold file, then run: skiair ${command(gold)}`] : []),
  ]
}

export const strays = (project: Project, all: readonly Unit[]): { file: string; unit: string; results: Result[] }[] =>
  strayGold(project.root, new Set(goldFiles(project.root, project.config.adapter, all, project.config.gold).values()), project.config.gold).map(({ file, gold, error }) => {
    const shown = shownPath(project.root, file)
    if (gold === undefined) return { file, unit: shown, results: [{ unit: { id: shown }, look: "*", status: "error", findings: [], error: error ?? "", fault: "gold" }] }
    const unit = { id: gold.unit }
    const entries = goldEntries(gold)
    return {
      file,
      unit: gold.unit,
      results: (entries.length === 0 ? [{ look: { id: "*" } as Look, data: undefined }] : entries.map((entry) => ({ look: entry.look, data: entry.gold.data }))).map(
        ({ look, data }): Result => ({ unit, look: look.id, ...(look.case === undefined ? {} : { case: look.case }), status: "gone", ...(data === undefined ? {} : { gold: data }), findings: [] }),
      ),
    }
  })

export const strayLine = (project: Project, stray: { file: string; unit: string }): string =>
  `${shownPath(project.root, stray.file)} holds the gold of ${stray.unit}, which units() no longer lists; drop it with: skiair accept ${arg(stray.unit)}`

const narrowing = (only: Only): string =>
  `${only.look === undefined ? "" : ` --look ${arg(only.look)}`}${only.case === undefined ? "" : ` --case ${arg(only.case)}`}`

const scoped = (ids: readonly string[], options: CheckOptions, whole: string, dirty: () => boolean): string =>
  ids.length <= 10 || (options.units.length === 0 && dirty())
    ? ` ${quoted(ids)}`
    : options.changed
      ? ` --changed${options.base === "HEAD" ? "" : ` --base ${arg(options.base)}`}`
      : options.units.length > 0
        ? ` ${quoted(options.units)}`
        : whole

const broadWhy = (ids: readonly string[], options: CheckOptions, whole: string, dirty: () => boolean): string[] =>
  ids.length > 10 && options.units.length === 0 && (options.changed || whole !== "") && dirty()
    ? [
        `  (not ${options.changed ? "--changed" : whole.trim()}: the checkout has changes that are not committed, which can be another agent's, and ${options.changed ? "--changed" : whole.trim()} would accept their units too)`,
      ]
    : []

const scopeLines = (scope: Scope | undefined, units: number, changed: number): string[] =>
  scope === undefined || scope.files.length === 0
    ? []
    : scope.read !== undefined
      ? [
          `reads named ${String(scope.read)} ${scope.read === 1 ? "unit" : "units"}, reach named ${String(units - scope.read - (scope.gold ?? 0))} more${scope.gold ? ` and ${String(scope.gold)} more had a changed gold file` : ""}; ${String(changed)} of them changed`,
          ...(scope.note === undefined ? [] : [scope.note]),
        ]
      : scope.note !== undefined
      ? [scope.note]
      : scope.named === undefined
        ? []
        : [
            `reach named ${String(units - (scope.gold ?? 0))} units${scope.gold ? ` and ${String(scope.gold)} more had a changed gold file` : ""}; ${String(changed)} of them changed`,
          ]

const cardResults = (context: Context, sheets: readonly Sheet[]): Result[] =>
  sheets.flatMap((sheet): Result[] => {
    if (sheet.gold === undefined || sheet.results.some((result) => result.status === "error")) return []
    let raw: unknown
    try {
      raw = context.project.config.adapter.card?.(sheet.unit)
    } catch (error) {
      return [{ unit: sheet.unit, look: "*", status: "error", findings: [], error: `card() failed: ${error instanceof Error ? error.message : String(error)}` }]
    }
    const card = parseCard(sheet.unit, raw)
    const now = card === undefined ? undefined : cardDigest(card)
    return now === sheet.gold.card ? [] : [{ unit: sheet.unit, look: "*", status: "card", findings: [] }]
  })

const goldOutsideGlobs = (project: Project): Promise<string[]> =>
  new Promise((done) => {
    execFile("git", ["grep", "-l", "-F", `"skiair": "${goldMarker}"`, "--", "*.json"], { cwd: project.root, encoding: "utf8" }, (error, stdout) => {
      const globs = project.config.gold ?? defaultGold
      done(error === null ? stdout.split("\n").filter((file) => file !== "" && !globs.some((glob) => path.posix.matchesGlob(file, glob))) : [])
    })
  })

export type CheckOptions = Only & { readonly units: readonly string[]; readonly changed: boolean; readonly base: string }

export const check = async (context: Context, options: CheckOptions): Promise<number> => {
  const { project } = context
  const all = await allUnits(project)
  const chosen = selectUnits(all, options.units)
  const scope = options.changed ? await changedScope(project, all, chosen, options.base) : undefined
  const units = scope?.units ?? chosen
  const warnings = new Set<string>()
  const only = { ...(options.look === undefined ? {} : { look: options.look }), ...(options.case === undefined ? {} : { case: options.case }) }
  const full = options.units.length === 0 && options.look === undefined && options.case === undefined
  const drawing = drawn(context, units, only, { data: false, images: "none" }, warnings)
  const unlisted = full ? goldOutsideGlobs(project) : Promise.resolve([])
  const lost = full ? strays(project, all) : []
  const sheets = await drawing
  const found = [...results(sheets), ...cardResults(context, sheets), ...lost.flatMap((stray) => stray.results)]
  const acting = found.filter((result) => result.status !== "same")
  const changed = unitsWith(found, ["changed", "new", "gone", "card"])
  const fresh = unitsWith(found, ["changed", "new", "card"])
  const gone = unitsWith(found, ["gone"]).filter((id) => !fresh.includes(id))
  const summary = (["same", "changed", "new", "gone", "card", "error"] as const)
    .map((status) => [status, count(found, status)] as const)
    .filter(([, total]) => total > 0)
  const counted = units.length + new Set(lost.map((stray) => stray.unit)).size
  const reachLines = scopeLines(scope, units.length, unitsWith(found, ["changed", "new", "gone"]).length)
  const outside = await unlisted
  let uncommitted: boolean | undefined
  const dirty = (): boolean => (uncommitted ??= changedInCheckout(project.root))
  if (outside.length > 0) {
    warnings.add(
      `${outside.slice(0, 3).join(", ")}${outside.length > 3 ? ` and ${String(outside.length - 3)} more` : ""} ${outside.length === 1 ? "holds" : "hold"} skiair gold outside the gold globs (${(project.config.gold ?? defaultGold).join(", ")}), so check cannot see ${outside.length === 1 ? "it" : "them"}; add ${outside.length === 1 ? "its" : "their"} folder to gold in the config, or delete ${outside.length === 1 ? "it" : "them"}`,
    )
  }
  emit(
    context,
    {
      ...(scope === undefined ? {} : { files: scope.files }),
      ...(scope === undefined || scope.files.length === 0 ? {} : { reach: scope.named === undefined ? { note: scope.note } : { named: units.length, changed: changed.length } }),
      results: found.map(plain),
      summary: Object.fromEntries(summary),
    },
    () => [
      ...columns(acting.map((result) => (result.status === "card" ? ["card", result.unit.id, "its card changed since the gold"] : [result.status, result.unit.id, ...named(result), result.status === "changed" && result.gold === result.digest ? "findings only, data same as gold" : (result.error ?? "")]))),
      scope !== undefined && counted === 0
        ? `no unit reached by ${String(scope.files.length)} changed files`
        : `${String(found.filter((result) => result.status !== "card").length)} drawings in ${String(counted)} units: ${acting.length === 0 ? "all same as gold" : summary.map(([status, total]) => `${String(total)} ${status === "card" ? "card changed" : status}`).join(", ")}`,
      ...reachLines,
      ...unitsWith(found, ["changed"])
        .slice(0, 1)
        .map((id) => `see what changed: skiair show ${arg(id)}`),
      ...(fresh.length > 0 ? [`make it gold: skiair accept${scoped(fresh, options, " --all", dirty)}${narrowing(options)}`, ...broadWhy(fresh, options, " --all", dirty)] : []),
      ...(gone.length > 0 ? [`drop the gold of what is gone: skiair accept ${quoted(gone)}`] : []),
      ...fixLines(found, (ids) => `check${scoped(ids, options, "", () => false)}`),
    ],
    warnings,
  )
  return acting.length > 0 ? 1 : 0
}

export type ShowOptions = Only & { readonly unit: string | undefined; readonly out?: string }

const findingText = (finding: Finding): string => `${finding.code}  ${finding.message}${finding.at === undefined ? "" : ` (at ${finding.at})`}`

const findingRows = (result: Result): string[] => {
  const gold = result.goldFindings ?? []
  const now = result.findings
  if (sameFindings(gold, now)) return gold.map((finding) => `  finding in gold  ${findingText(finding)}`)
  return [...gold.map((finding) => `  finding in gold  ${findingText(finding)}`), ...now.map((finding) => `  finding now      ${findingText(finding)}`)]
}

const showLines = (result: Result, diff: ReturnType<typeof changes> | undefined, written: readonly string[]): string[] => {
  const head = [result.unit.id, ...named(result)].join("  ")
  const id = arg(result.unit.id)
  switch (result.status) {
    case "same":
      return [`${head}  same as gold`, ...findingRows(result), ...written]
    case "new":
      return [`${head}  new, no gold yet`, ...findingRows(result), ...written]
    case "gone":
      return [`${head}  gone, the gold has a look the adapter no longer draws; drop it with: skiair accept ${id}`]
    case "error":
      return [`${head}  error: ${result.error ?? ""}`, ...(result.fault === "lock" ? [] : [`fix the ${result.fault === "gold" ? "gold file" : "adapter"}, then run: skiair show ${id}`])]
    case "changed":
      break
  }
  return [
    result.gold === result.digest ? `${head}  changed findings, data same as gold` : `${head}  changed  ${short(result.gold)} -> ${short(result.digest)}`,
    ...findingRows(result),
    ...(diff ?? []).slice(0, shown).map((change) => `  ${change.path}: ${value(change.before)} -> ${value(change.after)}`),
    ...(diff !== undefined && diff.length > shown ? [`  and ${String(diff.length - shown)} more`] : []),
    ...written,
  ]
}

const showEnd = (reports: readonly { readonly result: Result; readonly diff: ReturnType<typeof changes> | undefined }[]): string[] => {
  const moved = reports.filter(({ result }) => result.status === "changed" || result.status === "new")
  const first = moved[0]?.result
  if (first === undefined) return []
  const id = arg(first.unit.id)
  const uncached = moved.filter(({ result, diff }) => result.status === "changed" && diff === undefined).length
  return [
    ...(uncached === 0
      ? []
      : [
          uncached === 1
            ? `the gold drawing is not in .skiair/cache; to cache it, check out the commit that accepted it and run: skiair draw ${id}`
            : `the gold drawings of ${String(uncached)} looks are not in .skiair/cache; to cache them, check out the commit that accepted them and run: skiair draw ${id}`,
        ]),
    `make it gold: skiair accept ${id}${moved.length === 1 ? flags(first) : ""}`,
  ]
}

const objections = (context: Context, unit: Unit): ((digest: string | undefined) => string[]) => {
  const { root, config } = context.project
  const card = parseCard(unit, config.adapter.card?.(unit))
  if (card === undefined) return () => []
  const asked = card.rules.filter((rule) => rule.settledBy === undefined)
  const held = heldRules(asked, heldShareOf(config, configName(context.project)))
  const keys = new Set<string>(asked.filter((rule) => !held.has(rule.id)).map((rule) => ruleKey(card, rule)))
  const book = readBook(goldFile(root, config.adapter, unit), unit.id, root)
  return (digest) =>
    digest === undefined
      ? []
      : Object.entries(book.answers)
          .filter(([judge]) => !judge.startsWith("person."))
          .flatMap(([judge, looks]) =>
            Object.entries(looks[digest] ?? {}).flatMap(([key, stored]) => {
              if (!keys.has(key) || stored.answer !== "no") return []
              return [stored.fault === undefined ? `  note  ${judge}  ${stored.rule}  ${noteOf(stored) ?? ""}: ${stored.evidence}` : `  fault  ${judge}  ${stored.rule}  ${faultText(stored.fault)}: ${stored.evidence}`]
            }),
          )
}

export const show = async (context: Context, options: ShowOptions): Promise<number> => {
  if (options.unit === undefined) throw new SetupError("show needs one unit id; run `skiair check` to find the units that changed")
  const { root } = context.project
  const units = selectUnits(await allUnits(context.project), [options.unit])
  const out = options.out === undefined ? undefined : path.resolve(options.out)
  const warnings = new Set<string>()
  const warn = (line: string): void => void warnings.add(line)
  const found = results(await drawn(context, units, options, { data: true, images: out === undefined ? "none" : "unless-same" }, warnings))
  const objected = new Map(units.map((unit) => [unit, objections(context, unit)] as const))
  const reports = found.map((result) => {
    const before = result.gold === undefined || result.status !== "changed" ? undefined : cachedData(root, result.gold, warn)
    const diff = result.status === "changed" && before !== undefined ? changes(before, result.data) : undefined
    const files: string[] = []
    const notes: string[] = [...(objected.get(result.unit)?.(result.digest) ?? [])]
    if (out !== undefined && result.digest !== undefined && result.status !== "same") {
      const base = outBase(out, result)
      if (result.image === undefined) notes.push("  the adapter draws no image for this unit")
      else files.push(writeOut(`${base}.after.png`, result.image))
      const old = result.gold === undefined ? undefined : cachedImage(root, result.gold, warn)
      if (old !== undefined && result.status === "changed") files.push(writeOut(`${base}.before.png`, old))
      else if (result.status === "changed" && result.image !== undefined) {
        notes.push(
          `  no image of the gold drawing is cached; draw it on the commit that accepted it: skiair draw ${arg(result.unit.id)}${flags(result)} --out <dir>, or accept with --images`,
        )
      }
    }
    return { result, diff, files, notes }
  })
  emit(
    context,
    reports.map(({ result, diff, files }) => ({
      ...plain(result),
      ...(result.status === "changed" ? { cached: diff !== undefined, changes: diff ?? [] } : {}),
      files,
    })),
    () =>
      [...reports.flatMap(({ result, diff, files, notes }) => showLines(result, diff, [...files.map((file) => `  wrote ${file}`), ...notes])), ...showEnd(reports)],
    warnings,
  )
  return found.some((result) => result.status !== "same") ? 1 : 0
}

export const order = (items: Result[]): Result[] =>
  items.sort((a, b) => a.unit.id.localeCompare(b.unit.id) || (a.case ?? "").localeCompare(b.case ?? "") || a.look.localeCompare(b.look))

export type ReachOptions = { readonly units: readonly string[]; readonly base: string; readonly verify: boolean }

export const reach = async (context: Context, options: ReachOptions): Promise<number> => {
  const { project } = context
  const all = await allUnits(project)
  const chosen = selectUnits(all, options.units)
  const scope = await changedScope(project, all, chosen, options.base, "reach")
  const reached = scope.units.map((unit) => unit.id)
  const head = [`${String(scope.files.length)} changed files`, ...(scope.note === undefined ? [`reach named ${String(reached.length)} units: ${reached.join(", ")}`] : [scope.note])]
  if (!options.verify) {
    emit(context, { files: scope.files, named: scope.named ?? null, units: reached, ...(scope.note === undefined ? {} : { note: scope.note }) }, () => head)
    return 0
  }
  const warnings = new Set<string>()
  const found = results(await drawn(context, chosen, {}, { data: false, images: "none" }, warnings))
  const moved = unitsWith(found, ["changed", "new", "gone"])
  const missed = moved.filter((id) => !reached.includes(id))
  emit(
    context,
    { files: scope.files, named: scope.named ?? null, changed: moved, missed },
    () => [
      ...head,
      moved.length === 0
        ? "no unit changed, so there is nothing to verify; make a change reach should see, then run it again"
        : scope.named === undefined
          ? "reach named no list, so every unit counts as reached; that proves nothing about how sharp reach is: fix reach, then run it again"
          : missed.length === 0
          ? `reach named every unit that changed: ${moved.join(", ")}`
          : `reach missed ${String(missed.length)} of the ${String(moved.length)} units that changed: ${missed.join(", ")}`,
    ],
    warnings,
  )
  return missed.length > 0 || (scope.named === undefined && moved.length > 0) ? 1 : 0
}
