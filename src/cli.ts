import path from "node:path"
import { parseArgs } from "node:util"
import { check, draw, list, reach, show, type Context, type Io } from "./commands.ts"
import { availableParallelism } from "node:os"
import { seedFrom } from "./rand.ts"
import type { Read } from "./sample.ts"
import { createInterface } from "node:readline/promises"
import { commandWords, configNames, loadAt, locateProject, SetupError } from "./config.ts"
import { startCrew, type Crew } from "./crew.ts"
import { LockError } from "./gold.ts"

export type CliOptions = { readonly cwd?: string; readonly now?: () => Date; readonly read?: Read }

const usage = `usage: skiair <command> [options]

commands:
  list                              the units the adapter draws, and their looks
  draw <units...> [--out <dir>]     draw units; --out writes each drawing's data and PNG
  check [units...]                  compare every drawing with its gold; exit 1 when any is not the same
  check --changed [--base <ref>]    check only the units reach names for the files changed since --base (default HEAD)
  show <unit> [--out <dir>]         what changed since the gold, path by path; --out writes before and after PNGs
  accept <units...> | --all         make the current drawings gold; --images also caches their PNGs for show --out
  accept --changed [--base <ref>]   accept only what check --changed names
  accept <units...> --by <name>     accept what the judges refused, as the person who decides; recorded beside the gold
  reach [--base <ref>] --verify     draw every unit and name each changed unit reach missed
  eval <units...> | --changed       good? findings, then the card's measures, then the loop judges in the config
  eval <units...> --reask-notes     ask the judges again each objection that is a note, such as one stored before 0.4.0
  eval --sample <n> --by <name>     a person answers n stored questions; prints how often each judge agreed
  compare <units...> [--base <ref>] better? each changed look against --base (default HEAD), judged blind in both orders

options:
  --look <id>        only this look (draw, check, show, accept, eval, compare)
  --case <name>      only this case (draw, check, show, accept, eval, compare)
  --jobs <n>         draw on n worker threads (default: one per 16 drawings, at most 12 and the cores)
  --by <name>        the person who decides: on accept it overrides every refusal, recorded in the gold
  --seed <n>         the seed for --sample and compare (default: the clock)
  --json             machine-readable output
  --root <dir>       project root (default: the folder of the config)
  --config <file>    config file (default: nearest ${configNames.join(", ")})

units are ids or globs such as "shapes/*"`

const earlyCrew = 8

const readLine: Read = async (prompt) => {
  const lines = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return await lines.question(prompt)
  } finally {
    lines.close()
  }
}

const parse = (args: readonly string[]) =>
  parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      root: { type: "string" },
      config: { type: "string" },
      look: { type: "string" },
      case: { type: "string" },
      jobs: { type: "string" },
      images: { type: "boolean", default: false },
      out: { type: "string" },
      changed: { type: "boolean", default: false },
      base: { type: "string", default: "HEAD" },
      all: { type: "boolean", default: false },
      by: { type: "string" },
      verify: { type: "boolean", default: false },
      "reask-notes": { type: "boolean", default: false },
      sample: { type: "string" },
      seed: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  })

const optional = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: V }

export const runCli = async (args: readonly string[], io: Io, options: CliOptions = {}): Promise<number> => {
  const cwd = options.cwd ?? process.cwd()
  const refuse = (problem: string, help = ""): number => {
    if (args.includes("--json")) io.out(JSON.stringify({ error: problem }, null, 2))
    io.err(`${problem}${help}`)
    return 2
  }
  let parsed: ReturnType<typeof parse>
  try {
    parsed = parse(args)
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error), `\n\n${usage}`)
  }
  const { values, positionals } = parsed
  const [command, ...rest] = positionals
  if (values.help || command === undefined) {
    io.out(usage)
    return command === undefined && !values.help ? 2 : 0
  }
  const commands = ["list", "draw", "check", "show", "accept", "reach", "eval", "compare"]
  let crew: Crew | undefined
  let say = (line: string): string => line
  if (!commands.includes(command)) return refuse(`unknown command ${command}; commands: ${commands.join(", ")}`, `\n\n${usage}`)
  try {
    const jobs = values.jobs === undefined ? undefined : Number(values.jobs)
    if (jobs !== undefined && (!Number.isInteger(jobs) || jobs < 1)) throw new SetupError("--jobs takes a whole number of at least 1")
    if (values["reask-notes"] && (command !== "eval" || values.sample !== undefined)) throw new SetupError("--reask-notes is for eval: it asks the judges again the objections that are notes")
    const place = locateProject({ cwd, ...optional("root", values.root), ...optional("config", values.config) })
    crew = command === "list" || (command === "reach" && !values.verify) ? undefined : startCrew(place, values.changed ? 0 : Math.min(jobs ?? earlyCrew, earlyCrew, availableParallelism()))
    const project = await loadAt(place)
    say = commandWords(project.config.commands)
    const context: Context = {
      project,
      cwd: path.resolve(cwd),
      io,
      json: values.json,
      now: options.now ?? (() => new Date()),
      ...optional("jobs", jobs),
      ...optional("crew", crew),
      say,
    }
    const look = { ...optional("look", values.look), ...optional("case", values.case) }
    const out = optional("out", values.out)
    switch (command) {
      case "list":
        return await list(context)
      case "draw":
        return await draw(context, { units: rest, ...look, ...out })
      case "check":
        return await check(context, { units: rest, changed: values.changed, base: values.base, ...look })
      case "show":
        if (rest.length > 1) throw new SetupError("show takes one unit; run it once per unit")
        return await show(context, { unit: rest[0], ...look, ...out })
      case "reach":
        return await reach(context, { units: rest, base: values.base, verify: values.verify })
      case "compare":
        return await (await import("./compare.ts")).compareUnits(context, { units: rest, base: values.base, seed: seedFrom(values.seed, context.now()), ...look })
      case "eval":
        if (values.sample === undefined) {
          return await (await import("./loop.ts")).evaluateLoop(context, { units: rest, changed: values.changed, base: values.base, reaskNotes: values["reask-notes"], ...look })
        }
        if (values.by === undefined) throw new SetupError("eval --sample needs --by <name>, the person who answers")
        if (options.read === undefined && process.stdin.isTTY !== true) {
          throw new SetupError("eval --sample asks a person at a terminal, and stdin is not one; give the command to a person to run in their terminal")
        }
        return await (await import("./sample.ts")).sampleCheck(
          context,
          { units: rest, size: Number(values.sample), by: values.by, seed: seedFrom(values.seed, context.now()) },
          options.read ?? readLine,
        )
      default:
        return await (await import("./gate.ts")).gatedAccept(context, {
          units: rest,
          all: values.all,
          changed: values.changed,
          base: values.base,
          images: values.images,
          ...look,
          ...optional("by", values.by),
        })
    }
  } catch (error) {
    if (error instanceof LockError) {
      if (values.json) io.out(JSON.stringify({ error: error.message }, null, 2))
      io.err(error.message)
      return 1
    }
    if (!(error instanceof SetupError)) {
      if (values.json) io.out(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }, null, 2))
      throw error
    }
    return refuse(say(error.message))
  } finally {
    await crew?.close()
  }
}
