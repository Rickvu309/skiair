import { SetupError } from "./config.ts"

export type Random = () => number

export const seeded = (seed: number): Random => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const shuffled = <T>(items: readonly T[], random: Random): T[] => {
  const out = [...items]
  for (let index = out.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    ;[out[index], out[other]] = [out[other] as T, out[index] as T]
  }
  return out
}

export const nextSeed = (random: Random): number => Math.floor(random() * 4294967296)

export const seedFrom = (value: string | undefined, now: Date): number => {
  if (value === undefined) return now.getTime() % 4294967296
  const seed = Number(value)
  if (!Number.isInteger(seed) || seed < 0) throw new SetupError("--seed takes a whole number of at least 0")
  return seed
}
