export type Change = { readonly path: string; readonly before?: unknown; readonly after?: unknown }

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const keyPath = (at: string, key: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(key) ? (at === "" ? key : `${at}.${key}`) : `${at}[${JSON.stringify(key)}]`

const walk = (before: unknown, after: unknown, at: string, out: Change[]): void => {
  if (Array.isArray(before) && Array.isArray(after)) {
    for (let index = 0; index < Math.max(before.length, after.length); index++) {
      const path = `${at}[${String(index)}]`
      if (index >= after.length) out.push({ path, before: before[index] })
      else if (index >= before.length) out.push({ path, after: after[index] })
      else walk(before[index], after[index], path, out)
    }
    return
  }
  if (isRecord(before) && isRecord(after)) {
    for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      const path = keyPath(at, key)
      if (!Object.hasOwn(after, key)) out.push({ path, before: before[key] })
      else if (!Object.hasOwn(before, key)) out.push({ path, after: after[key] })
      else walk(before[key], after[key], path, out)
    }
    return
  }
  if (!Object.is(before, after)) out.push({ path: at === "" ? "(top)" : at, before, after })
}

export const changes = (before: unknown, after: unknown): Change[] => {
  const out: Change[] = []
  walk(before, after, "", out)
  return out
}
