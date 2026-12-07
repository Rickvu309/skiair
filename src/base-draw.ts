import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { lookKey } from "./base.ts"
import { loadAt, type Project } from "./config.ts"
import { startCrew, type Crew } from "./crew.ts"
import { shownPath } from "./files.ts"
import { drawUnits } from "./run.ts"
import { git, linkModules, markScratch, removeScratch, scratchFolder } from "./scratch.ts"

export type BaseJob = {
  readonly top: string
  readonly dir: string
  readonly sha: string
  readonly file: string
  readonly root: string
  readonly here: string
}

export type BaseWanted = { readonly ids: readonly string[]; readonly wanted: readonly string[] }

export type BaseDrawn = {
  readonly unit: string
  readonly look: string
  readonly case?: string
  readonly status: string
  readonly digest?: string
  readonly image?: Uint8Array
  readonly error?: string
}

export type BaseReply =
  | { readonly results: readonly BaseDrawn[]; readonly warnings: readonly string[] }
  | { readonly problems: readonly string[] }
  | { readonly failed: string }

export type BaseLoad = { readonly loading: true } | { readonly loaded: true }

const send = process.send?.bind(process)
if (send === undefined) throw new Error("skiair's base draw runs only as a child process of skiair compare")

const tell = (message: BaseLoad): void => {
  if (process.connected) send(message, () => undefined)
}

const job = JSON.parse(process.argv[2] ?? "{}") as BaseJob
let removed = false
const remove = (): void => {
  if (removed) return
  removed = true
  process.chdir(tmpdir())
  removeScratch(job.top, job.dir)
}
process.on("disconnect", () => {
  remove()
  process.exit(0)
})
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
  process.on(signal, () => {
    remove()
    process.exit(code)
  })
}

const failed = (error: unknown): BaseReply => ({ failed: error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error) })

const prepare = async (): Promise<{ project: Project; crew: Crew } | BaseReply> => {
  const at = job.sha.slice(0, 12)
  for (const [what, file] of [["config", job.file], ["root", job.root]] as const) {
    const inside = path.relative(job.top, file)
    if (inside.startsWith("..") || path.isAbsolute(inside)) return { problems: [`the ${what} ${file} is outside the repository ${job.top}, so the base commit cannot hold it`] }
  }
  git(job.top, ["worktree", "add", "--detach", "--quiet", job.dir, job.sha])
  markScratch(job.dir)
  const copies = linkModules(job.top, job.dir, job.root, job.sha)
  if (copies.length > 0) {
    return {
      problems: copies.map(
        (copy) =>
          `${copy.at} is a copy of the workspace package ${copy.name} (${copy.folder}), not a link to it, so the base would draw with today's code; install workspace packages as links (pnpm: no injected dependencies; npm: no install-links), then run compare again`,
      ),
    }
  }
  const file = path.join(job.dir, path.relative(job.top, job.file))
  if (!existsSync(file)) return { problems: [`${shownPath(job.top, job.file)} does not exist at ${at}, so the base cannot be drawn`] }
  const folder = scratchFolder(job.top, job.dir, job.root, job.here)
  if (folder !== job.dir) process.chdir(folder)
  const place = { file, root: path.join(job.dir, path.relative(job.top, job.root)) }
  const crew = startCrew(place, 1)
  tell({ loading: true })
  const project = await loadAt(place)
  tell({ loaded: true })
  return { project, crew }
}

const prepared = prepare().catch(failed)

const draw = async (asked: BaseWanted): Promise<BaseReply> => {
  const ready = await prepared
  if (!("project" in ready)) return ready
  const { project, crew } = ready
  try {
    const ids = new Set(asked.ids)
    const wanted = new Set(asked.wanted)
    const units = (await project.config.adapter.units()).filter((unit) => ids.has(unit.id))
    const warnings: string[] = []
    const sheets = await drawUnits(project, units, {
      pick: (unit, look) => wanted.has(lookKey(unit.id, look.id, look.case)),
      want: { data: false, images: "all" },
      jobs: 1,
      crew,
      warn: (line) => warnings.push(line),
    })
    const results = sheets.flatMap((sheet) =>
      sheet.results.map((result): BaseDrawn => ({
        unit: result.unit.id,
        look: result.look,
        status: result.status,
        ...(result.case === undefined ? {} : { case: result.case }),
        ...(result.digest === undefined ? {} : { digest: result.digest }),
        ...(result.image === undefined ? {} : { image: result.image }),
        ...(result.error === undefined ? {} : { error: result.error }),
      })),
    )
    return { results, warnings }
  } finally {
    await crew.close()
  }
}

process.once("message", (asked: BaseWanted) => {
  void draw(asked)
    .catch(failed)
    .then((reply) => {
      remove()
      send(reply, () => process.disconnect())
    })
})
