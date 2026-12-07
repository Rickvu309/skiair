import { createHash, randomUUID } from "node:crypto"
import { closeSync, constants, openSync, readFileSync, readlinkSync, rmSync, statSync, unlinkSync } from "node:fs"
import { hostname } from "node:os"
import path from "node:path"
import { create, LockError, shownPath, storeOf } from "./files.ts"

export { LockError } from "./files.ts"

type Holder = {
  readonly host: string
  readonly pid: number
  readonly holding: string
  readonly platform: string
  readonly boot?: string
  readonly machine?: string
  readonly ns?: string
  readonly start?: string
}

type State = "alive" | "gone" | "unknown"

const codeOf = (error: unknown): string | undefined => (error as { code?: string }).code

const started = (pid: number | "self"): string | "gone" | undefined => {
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8")
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]
  } catch (error) {
    return codeOf(error) === "ENOENT" ? "gone" : undefined
  }
}

const machineId = (): Pick<Holder, "machine"> => {
  try {
    const id = readFileSync("/etc/machine-id", "utf8").trim()
    return id === "" ? {} : { machine: id }
  } catch {
    return {}
  }
}

const linux = (): Pick<Holder, "boot" | "machine" | "ns" | "start"> => {
  try {
    const start = started("self")
    if (start === undefined || start === "gone") return {}
    return { boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(), ...machineId(), ns: readlinkSync("/proc/self/ns/pid"), start }
  } catch {
    return {}
  }
}

let self: Omit<Holder, "holding"> | undefined

const selfOf = (): Omit<Holder, "holding"> =>
  (self ??= { host: hostname(), pid: process.pid, platform: process.platform, ...(process.platform === "linux" ? linux() : {}) })

const parsed = (text: string): Holder | undefined => {
  try {
    const value = JSON.parse(text) as Partial<Holder> | null
    if (typeof value?.host !== "string" || !Number.isInteger(value.pid) || (value.pid as number) <= 0 || typeof value.holding !== "string" || typeof value.platform !== "string") return undefined
    return value as Holder
  } catch {
    return undefined
  }
}

const olderFormat = /^(?:\S+ )?\d+ \S+$/

const unreadableFor = 1000

const stateOf = (text: string, lock: string): State => {
  const holder = parsed(text)
  if (holder === undefined) {
    if (olderFormat.test(text)) return "unknown"
    try {
      return Date.now() - statSync(lock).mtimeMs > unreadableFor ? "gone" : "alive"
    } catch {
      return "alive"
    }
  }
  const me = selfOf()
  if (holder.host !== me.host || holder.platform !== me.platform) return "unknown"
  if (me.platform === "linux") {
    if (me.machine !== undefined && holder.machine === me.machine && me.boot !== undefined && typeof holder.boot === "string" && holder.boot !== me.boot) return "gone"
    if (me.boot === undefined || me.ns === undefined || holder.boot !== me.boot || holder.ns !== me.ns || holder.start === undefined) return "unknown"
    const start = started(holder.pid)
    if (start === undefined) return "unknown"
    return start === holder.start ? "alive" : "gone"
  }
  try {
    process.kill(holder.pid, 0)
    return "alive"
  } catch (error) {
    return codeOf(error) === "ESRCH" ? "gone" : "alive"
  }
}

const readLock = (lock: string): string | undefined => {
  try {
    return readFileSync(lock, "utf8")
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined
    throw error
  }
}

const takeLock = (root: string, lock: string, me: string): true | Exclude<State, "gone"> => {
  for (;;) {
    if (create(root, lock, me)) return true
    const seen = readLock(lock)
    if (seen === undefined) continue
    const state = stateOf(seen, lock)
    if (state !== "gone") return state
    const reap = `${lock}.reap-${createHash("sha256").update(seen).digest("hex").slice(0, 16)}`
    if (takeLock(root, reap, me) !== true) return "alive"
    try {
      if (readLock(lock) === seen) rmSync(lock, { force: true })
    } finally {
      rmSync(reap, { force: true })
    }
  }
}

const exclusive = constants.O_RDWR | constants.O_CREAT | ((constants as { UV_FS_O_EXLOCK?: number }).UV_FS_O_EXLOCK ?? 0x10000000)

const handles = new Map<string, number>()

let alone = false

const proveAlone = (root: string, lock: string): void => {
  if (alone) return
  try {
    closeSync(openSync(lock, "r"))
  } catch (error) {
    if (codeOf(error) !== "EBUSY") throw error
    alone = true
    return
  }
  throw new LockError(`${shownPath(root, lock)} could be opened a second time while skiair held it with no sharing, so this drive cannot hold a gold lock; keep the project on a local NTFS or ReFS drive`)
}

const takeHandle = (root: string, lock: string): true | Exclude<State, "gone"> => {
  let handle: number
  try {
    handle = openSync(lock, exclusive)
  } catch (error) {
    if (["EBUSY", "EPERM", "EACCES"].includes(codeOf(error) ?? "")) return "alive"
    throw error
  }
  let text: string
  try {
    text = readFileSync(handle, "utf8")
  } catch {
    text = ""
  }
  if (olderFormat.test(text) || (parsed(text)?.platform ?? "win32") !== "win32") {
    closeSync(handle)
    return "unknown"
  }
  try {
    proveAlone(root, lock)
  } catch (error) {
    closeSync(handle)
    throw error
  }
  handles.set(lock, handle)
  return true
}

const dropHandle = (lock: string): void => {
  const handle = handles.get(lock)
  if (handle === undefined) return
  handles.delete(lock)
  closeSync(handle)
  try {
    unlinkSync(lock)
  } catch {
    return
  }
}

const windows = process.platform === "win32"

const take = (root: string, lock: string, me: string): true | Exclude<State, "gone"> => (windows ? takeHandle(root, lock) : takeLock(root, lock, me))

const drop = (lock: string, me: string): void => {
  if (windows) dropHandle(lock)
  else if (readLock(lock) === me) rmSync(lock, { force: true })
}

const holding = (): string => JSON.stringify({ ...selfOf(), holding: randomUUID() })

const readable = (lock: string): string | undefined => {
  try {
    return readLock(lock) ?? ""
  } catch (error) {
    if (windows) return undefined
    throw error
  }
}

const heldBy = (lock: string): string => {
  const text = readable(lock)
  if (text === undefined) return "another running process"
  const holder = parsed(text)
  if (holder !== undefined) return `skiair on ${holder.host}, pid ${String(holder.pid)},`
  const [host, pid] = olderFormat.test(text) ? (text.split(" ").length === 3 ? text.split(" ") : ["this host", text.split(" ")[0]]) : []
  return host === undefined ? "a file skiair cannot read" : `an older skiair on ${host}, pid ${pid ?? ""},`
}

export const lockSeconds = 30

const pause = new Int32Array(new SharedArrayBuffer(4))

const lockOf = (root: string, gold: string, kind: string): string =>
  path.join(storeOf(root, "locks"), `${createHash("sha256").update(shownPath(root, gold).toLowerCase()).digest("hex").slice(0, 32)}.${kind}`)

const named = (root: string, gold: string, lock: string): string => `the lock of ${shownPath(root, gold)}, ${shownPath(root, lock)},`

export const lockGold = <T>(root: string, file: string, work: () => T): T => {
  const lock = lockOf(root, file, "lock")
  const me = holding()
  const since = Date.now()
  while (take(root, lock, me) !== true) {
    if (Date.now() - since > lockSeconds * 1000) {
      throw new LockError(
        `${named(root, file, lock)} has been held by ${heldBy(lock)} for ${String(lockSeconds)} s; when no skiair is running there, delete ${shownPath(root, lock)} and run the command again`,
      )
    }
    Atomics.wait(pause, 0, 0, 5)
  }
  try {
    return work()
  } finally {
    drop(lock, me)
  }
}

const takeWaiting = async (root: string, gold: string, lock: string, me: string): Promise<void> => {
  let unknownSince: number | undefined
  for (;;) {
    const state = take(root, lock, me)
    if (state === true) return
    unknownSince = state === "unknown" ? (unknownSince ?? Date.now()) : undefined
    if (unknownSince !== undefined && Date.now() - unknownSince > lockSeconds * 1000) {
      throw new LockError(
        `${named(root, gold, lock).replace("the lock of", "the judging lock of")} has been held by ${heldBy(lock)} for ${String(lockSeconds)} s, and skiair cannot check that it still runs; when no skiair is judging there, delete ${shownPath(root, lock)} and run the command again`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

export const whileJudging = async <T>(root: string, golds: readonly string[], work: () => Promise<T>): Promise<T> => {
  const locks = [...new Map(golds.map((gold) => [lockOf(root, gold, "judging.lock"), gold] as const))].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const me = holding()
  const taken: string[] = []
  try {
    for (const [lock, gold] of locks) {
      await takeWaiting(root, gold, lock, me)
      taken.push(lock)
    }
    return await work()
  } finally {
    for (const lock of taken) drop(lock, me)
  }
}

export const goldLock = (root: string, gold: string): string => lockOf(root, gold, "lock")
