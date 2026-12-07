import { linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { threadId } from "node:worker_threads"
import { LockError } from "./lock.ts"

const windows = process.platform === "win32"

const codeOf = (error: unknown): string | undefined => (error as { code?: string }).code

const pause = new Int32Array(new SharedArrayBuffer(4))

const held = (error: unknown): boolean => windows && ["EPERM", "EACCES", "EBUSY"].includes(codeOf(error) ?? "")

export const heldSeconds = 10

const patiently = <T>(work: () => T, limit = heldSeconds * 1000): T => {
  for (let wait = 1, waited = 0; ; waited += wait, wait = Math.min(wait * 2, 100)) {
    try {
      return work()
    } catch (error) {
      if (!held(error) || waited > limit) throw error
      Atomics.wait(pause, 0, 0, wait)
    }
  }
}

export const shownPath = (from: string, to: string): string => path.relative(from, to).split(path.sep).join("/")

const leftover = /\.(?:json|lock|reap-[0-9a-f]{16})\.(\d+)\.\d+\.\d+\.tmp$/

const leftoverAfter = 10_000

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return codeOf(error) !== "ESRCH"
  }
}

const swept = new Map<string, number>()

export const sweep = (dir: string): void => {
  if (Date.now() - (swept.get(dir) ?? -Infinity) < leftoverAfter) return
  swept.set(dir, Date.now())
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    const pid = leftover.exec(name)?.[1]
    if (pid === undefined || alive(Number(pid))) continue
    try {
      const file = path.join(dir, name)
      if (Date.now() - statSync(file).mtimeMs > leftoverAfter) rmSync(file, { force: true })
    } catch {
      continue
    }
  }
}

const removeTemp = (temp: string): void => {
  try {
    patiently(() => rmSync(temp, { force: true }))
  } catch {
    return
  }
}

let temporary = 0

const written = (file: string, text: string): string => {
  mkdirSync(path.dirname(file), { recursive: true })
  sweep(path.dirname(file))
  const temp = `${file}.${String(process.pid)}.${String(threadId)}.${String(temporary++)}.tmp`
  writeFileSync(temp, text)
  return temp
}

const blocked = (root: string, file: string, error: unknown, doing: string): unknown => {
  if (!held(error)) return error
  return new LockError(`another program has ${shownPath(root, file)} open, so skiair could not ${doing} it within ${String(heldSeconds)} s${doing === "read" ? "" : "; the file is unchanged"}; once that program lets it go, run the command again`)
}

export const replace = (root: string, file: string, text: string): void => {
  const temp = written(file, text)
  try {
    patiently(() => renameSync(temp, file))
  } catch (error) {
    removeTemp(temp)
    throw blocked(root, file, error, "replace")
  }
}

export const create = (file: string, text: string): boolean => {
  const temp = written(file, text)
  try {
    patiently(() => linkSync(temp, file), 1000)
    return true
  } catch (error) {
    const code = codeOf(error)
    if (code === "EEXIST") return false
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "ENOSYS") throw error
    try {
      writeFileSync(file, text, { flag: "wx" })
      return true
    } catch (again) {
      if (codeOf(again) === "EEXIST") return false
      throw again
    }
  } finally {
    removeTemp(temp)
  }
}

export const remove = (root: string, file: string): void => {
  try {
    patiently(() => rmSync(file, { force: true }))
  } catch (error) {
    throw blocked(root, file, error, "delete")
  }
}

export const readText = (root: string, file: string): string | undefined => {
  try {
    return patiently(() => readFileSync(file, "utf8"))
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined
    throw blocked(root, file, error, "read")
  }
}

export const sameText = (text: string, before: string | undefined): boolean => before !== undefined && (text === before || text === before.replaceAll("\r\n", "\n"))

export const realPath = (file: string): string => (windows ? realpathSync.native(file) : realpathSync(file))
