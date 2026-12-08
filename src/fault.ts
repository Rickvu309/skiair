import type { Card, Fault, FaultKind, Place, Places } from "./types.ts"

export const defaultFaults: readonly FaultKind[] = [
  { kind: "clipped", what: "text cut off by its box or by the edge of the picture" },
  { kind: "overlap", what: "text that overlaps other text or a shape" },
  { kind: "outside", what: "a label outside the box or shape it belongs to" },
  { kind: "collision", what: "two elements that collide or cover each other" },
  { kind: "low-contrast", what: "text or a mark below 4.5:1 contrast against what is behind it, or 3:1 for large text" },
  { kind: "misaligned", what: "elements meant to line up that are off by a visible, measurable amount" },
  { kind: "missing", what: "an element the data or the job asks for that is not drawn" },
]

export const regions = ["top left", "top", "top right", "left", "middle", "right", "bottom left", "bottom", "bottom right"] as const

export const faultsOf = (card: Pick<Card, "faults">): readonly FaultKind[] => [...defaultFaults, ...(card.faults ?? [])]

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const plain = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase()

const longest = 200

export type Judged = { readonly fault: Fault } | { readonly note: string }

const placeOf = (raw: unknown): Place | string => {
  const none = "names no place: a layer, a label's words or a region"
  if (!isRecord(raw)) return none
  const keys = Object.keys(raw)
  const key = keys[0]
  if (keys.length !== 1 || (key !== "layer" && key !== "text" && key !== "region")) return none
  const value = raw[key]
  if (typeof value !== "string" || value.trim() === "" || value.length > longest || value.includes("\n")) return none
  if (key === "region" && !(regions as readonly string[]).includes(plain(value))) return `names the region ${JSON.stringify(value)}, which is not one of ${regions.join(", ")}`
  return key === "layer" ? { layer: value } : key === "text" ? { text: value } : { region: plain(value) }
}

const checkedPlace = (kind: string, at: Place, places: Places | undefined): string | undefined => {
  if ("layer" in at && places?.layers !== undefined && !places.layers.some((layer) => plain(layer) === plain(at.layer))) {
    return `names the layer ${JSON.stringify(at.layer)}, which the drawing does not hold`
  }
  if ("text" in at && places?.texts !== undefined) {
    const texts = places.texts.map(plain)
    if (kind === "missing" && texts.includes(plain(at.text))) return `says the text ${JSON.stringify(at.text)} is missing, but the drawing shows it`
    if (kind !== "missing" && !texts.some((text) => text.includes(plain(at.text)))) return `quotes the text ${JSON.stringify(at.text)}, which the drawing does not show`
  }
  return undefined
}

export const judgedNo = (raw: unknown, kinds: readonly FaultKind[], places: Places | undefined): Judged => {
  if (raw === undefined || raw === null) return { note: "names no fault kind and place" }
  if (!isRecord(raw)) return { note: "names no fault kind and place" }
  const kind = raw["kind"]
  if (typeof kind !== "string" || !kinds.some((each) => each.kind === kind)) return { note: `names the fault kind ${JSON.stringify(kind)}, which is not on the list` }
  const at = placeOf(raw["at"])
  if (typeof at === "string") return { note: at }
  const wrong = checkedPlace(kind, at, places)
  return wrong === undefined ? { fault: { kind, at } } : { note: wrong }
}

export const placeText = (at: Place): string => ("layer" in at ? `layer ${JSON.stringify(at.layer)}` : "text" in at ? `text ${JSON.stringify(at.text)}` : `region ${JSON.stringify(at.region)}`)

export const faultText = (fault: Fault): string => `${fault.kind} at ${placeText(fault.at)}`

export const legacyNote = "answered before 0.4.0, with no fault kind"
