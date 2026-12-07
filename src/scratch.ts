import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { hostname } from "node:os"
import path from "node:path"
import { realPath, shownPath } from "./files.ts"

export const git = (cwd: string, args: readonly string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

export const host = createHash("sha256").update(hostname()).digest("hex").slice(0, 8)
const scratchName = /^skiair-base-([0-9a-f]{8})-(\d+)-/

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string }).code !== "ESRCH"
  }
}

const windows = process.platform === "win32"

export const removeScratch = (top: string, dir: string): void => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  } catch {
    return
  }
  try {
    git(top, ["worktree", "remove", "--force", dir])
  } catch {
    return
  }
}

const mark = "skiair-scratch"

export const markScratch = (dir: string): void => writeFileSync(path.join(git(dir, ["rev-parse", "--absolute-git-dir"]), mark), "")

const marked = (top: string): Set<string> => {
  const records = path.join(git(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), "worktrees")
  const found = new Set<string>()
  for (const name of existsSync(records) ? readdirSync(records) : []) {
    try {
      if (existsSync(path.join(records, name, mark))) found.add(path.resolve(path.dirname(readFileSync(path.join(records, name, "gitdir"), "utf8").trim())))
    } catch {
      continue
    }
  }
  return found
}

export const leftoverScratches = (top: string): string[] => {
  const named = git(top, ["worktree", "list", "--porcelain"])
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
    .filter((dir) => {
      const match = scratchName.exec(path.basename(dir))
      return match !== null && match[1] === host && !alive(Number(match[2]))
    })
  if (named.length === 0) return []
  const ours = marked(top)
  return named.filter((dir) => ours.has(path.resolve(dir)))
}


const outside = (relative: string): boolean => relative === "" || relative.startsWith("..") || path.isAbsolute(relative)

export type Copy = { readonly at: string; readonly name: string; readonly folder: string }

const link = (to: string, at: string, from: string): void => {
  if (!windows) return symlinkSync(to, at)
  let folder = false
  try {
    folder = statSync(from).isDirectory()
  } catch {
    folder = false
  }
  if (folder) return symlinkSync(to, at, "junction")
  try {
    symlinkSync(to, at, "file")
  } catch {
    try {
      copyFileSync(from, at)
    } catch {
      return
    }
  }
}

const linkEntry = (top: string, scratch: string, source: string, target: string, workspaces: ReadonlyMap<string, string>, name: string): Copy | undefined => {
  let real: string
  try {
    real = realPath(source)
  } catch {
    link(source, target, source)
    return undefined
  }
  const relative = path.relative(top, real)
  const workspace = !outside(relative) && !relative.split(path.sep).includes("node_modules")
  link(workspace ? path.join(scratch, relative) : source, target, source)
  const folder = workspaces.get(name)
  return folder !== undefined && !workspace ? { at: shownPath(top, source), name, folder } : undefined
}

const mirrorModules = (top: string, scratch: string, from: string, into: string, workspaces: ReadonlyMap<string, string>): Copy[] => {
  const copies: (Copy | undefined)[] = []
  mkdirSync(into, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name)
    const target = path.join(into, entry.name)
    if (existsSync(target)) continue
    if (entry.name.startsWith("@") && entry.isDirectory()) {
      mkdirSync(target)
      for (const inner of readdirSync(source)) copies.push(linkEntry(top, scratch, path.join(source, inner), path.join(target, inner), workspaces, `${entry.name}/${inner}`))
    } else copies.push(linkEntry(top, scratch, source, target, workspaces, entry.name))
  }
  return copies.filter((copy) => copy !== undefined)
}

const packageFolders = (top: string, sha: string): string[] =>
  git(top, ["ls-tree", "-r", "--name-only", sha])
    .split("\n")
    .filter((file) => /(^|\/)package\.json$/.test(file) && !file.split("/").includes("node_modules"))
    .map((file) => path.dirname(file))

const workspaceNames = (scratch: string, folders: readonly string[]): Map<string, string> => {
  const names = new Map<string, string>()
  for (const folder of folders) {
    try {
      const name: unknown = (JSON.parse(readFileSync(path.join(scratch, folder, "package.json"), "utf8")) as { name?: unknown }).name
      if (typeof name === "string" && name !== "") names.set(name, folder)
    } catch {
      continue
    }
  }
  return names
}

export const linkModules = (top: string, scratch: string, root: string, sha: string): Copy[] => {
  const packages = packageFolders(top, sha)
  const workspaces = workspaceNames(scratch, packages)
  const folders = new Set([".", path.relative(top, root) || ".", ...packages])
  const copies: Copy[] = []
  for (const folder of folders) {
    const modules = path.join(top, folder, "node_modules")
    if (existsSync(modules) && existsSync(path.join(scratch, folder))) copies.push(...mirrorModules(top, scratch, modules, path.join(scratch, folder, "node_modules"), workspaces))
  }
  return copies
}

export const scratchFolder = (top: string, scratch: string, root: string, here: string): string => {
  const inside = path.relative(realPath(top), realPath(here))
  const folder = inside === "" ? scratch : outside(inside) ? path.join(scratch, path.relative(top, root)) : path.join(scratch, inside)
  mkdirSync(folder, { recursive: true })
  return folder
}

