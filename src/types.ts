export type Unit = { readonly id: string; readonly kind?: string; readonly tags?: readonly string[] }
export type Look = { readonly id: string; readonly case?: string }

export type Finding = { readonly code: string; readonly message: string; readonly at?: string }

export type Value = number | readonly number[]
export type Measures = Readonly<Record<string, Value>>

export type Drawing = {
  readonly data: unknown
  readonly findings?: readonly Finding[]
  readonly image?: () => Promise<Uint8Array>
  readonly measures?: () => Measures | Promise<Measures>
  readonly reads?: readonly string[]
  readonly checked?: readonly string[]
  readonly places?: () => Places | Promise<Places>
}

export type Places = { readonly layers?: readonly string[]; readonly texts?: readonly string[] }

export type Measure = {
  readonly id: string
  readonly what: string
  readonly min?: number
  readonly max?: number
  readonly unit?: string
}
export type Rule = { readonly id: string; readonly rule: string; readonly when?: string; readonly settledBy?: string }
export type FaultKind = { readonly kind: string; readonly what: string }
export type Card = {
  readonly job: string
  readonly context?: string
  readonly rules: readonly Rule[]
  readonly measures: readonly Measure[]
  readonly faults?: readonly FaultKind[]
}

type Maybe<T> = T | Promise<T>

export type Adapter = {
  readonly units: () => Maybe<readonly Unit[]>
  readonly looks: (unit: Unit) => readonly Look[]
  readonly draw: (unit: Unit, look: Look) => Maybe<Drawing>
  readonly goldPath?: (unit: Unit) => string
  readonly card?: (unit: Unit) => Card | undefined
  readonly reach?: (files: readonly string[]) => Maybe<readonly string[] | undefined>
}

export type Ask = { readonly image: string; readonly rule: string; readonly question: string; readonly when?: string }
export type Place = { readonly layer: string } | { readonly text: string } | { readonly region: string }
export type Fault = { readonly kind: string; readonly at: Place }
export type Answer = { readonly answer: "yes" | "no" | "n/a"; readonly evidence: string; readonly fault?: Fault }
export type Answers = Readonly<Record<string, Readonly<Record<string, Answer>>>>
export type Batch = { readonly dir: string; readonly brief: string; readonly asks: readonly Ask[] }
export type PairAsk = { readonly pair: string; readonly left: string; readonly right: string; readonly question: string }
export type Pick = { readonly pick: "left" | "right" | "same"; readonly evidence: string }
export type Picks = Readonly<Record<string, Pick>>
export type PairBatch = { readonly dir: string; readonly brief: string; readonly pairs: readonly PairAsk[] }
export type Judge = {
  readonly id: string
  readonly vendor: string
  readonly model?: string
  readonly maxImages?: number
  readonly loop?: boolean
  readonly run: (batch: Batch) => Promise<Answers>
  readonly compare?: (batch: PairBatch) => Promise<Picks>
}
export type Plant = { readonly id: string; readonly damage: (png: Uint8Array, seed: number) => Uint8Array }

export type Config = {
  readonly adapter: Adapter
  readonly judges?: readonly Judge[]
  readonly minVendors?: number
  readonly heldShare?: number
  readonly plants?: readonly Plant[]
  readonly concurrency?: number
  readonly jobs?: number
  readonly cacheMegabytes?: number
  readonly timeoutSeconds?: number
  readonly gold?: readonly string[]
  readonly findings?: "gold" | "refuse"
  readonly commands?: Readonly<Partial<Record<"skiair" | CommandName, string>>>
}

export type CommandName = "list" | "draw" | "check" | "show" | "accept" | "reach" | "eval" | "compare"

export const defineAdapter = (adapter: Adapter): Adapter => adapter

export const defineConfig = (config: Config): Config => config
