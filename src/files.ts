import { linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { threadId } from "node:worker_threads"

const windows = process.platform === "win32"

const codeOf = (error: unknown): string | undefined => (error as { code?: string }).code

const pause = new Int32Array(new SharedArrayBuffer(4))

const held = (error: unknown): boolean => windows && ["EPERM", "EACCES", "EBUSY"].includes(codeOf(error) ?? "")

const patiently = <T>(work: () => T, limit = 10_000): T => {
  for (let wait = 1, waited = 0; ; waited += wait, wait = Math.min(wait * 2, 100)) {
    try {
      return work()
    } catch (error) {
      if (!held(error) || waited > limit) throw error
      Atomics.wait(pause, 0, 0, wait)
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
  const temp = `${file}.${String(process.pid)}.${String(threadId)}.${String(temporary++)}.tmp`
  writeFileSync(temp, text)
  return temp
}

export const replace = (file: string, text: string): void => {
  const temp = written(file, text)
  try {
    patiently(() => renameSync(temp, file))
  } catch (error) {
    removeTemp(temp)
    throw error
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

export const remove = (file: string): void => patiently(() => rmSync(file, { force: true }))

export const readText = (file: string): string | undefined => {
  try {
    return patiently(() => readFileSync(file, "utf8"))
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined
    throw error
  }
}

export const sameText = (text: string, before: string | undefined): boolean => before !== undefined && (text === before || text === before.replaceAll("\r\n", "\n"))

export const realPath = (file: string): string => (windows ? realpathSync.native(file) : realpathSync(file))

export const shownPath = (from: string, to: string): string => path.relative(from, to).split(path.sep).join("/")
