import { linkSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { threadId } from "node:worker_threads"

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
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

export const create = (file: string, text: string): boolean => {
  const temp = written(file, text)
  try {
    linkSync(temp, file)
    return true
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === "EEXIST") return false
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "ENOSYS") throw error
    try {
      writeFileSync(file, text, { flag: "wx" })
      return true
    } catch (again) {
      if ((again as { code?: string }).code === "EEXIST") return false
      throw again
    }
  } finally {
    rmSync(temp, { force: true })
  }
}
