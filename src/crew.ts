import { Worker } from "node:worker_threads"
import { SetupError, type Place } from "./config.ts"
import { defaultSeconds, message, type Drawn, type Task } from "./draw.ts"

type Reply =
  | { readonly ready: true }
  | { readonly tick: true }
  | { readonly start: number; readonly drawn: readonly Drawn[] }
  | { readonly failed: string }

export type Crew = {
  readonly run: (tasks: readonly Task[], size: number, seconds?: number) => Promise<Drawn[]>
  readonly close: () => Promise<void>
}

type Chunk = { readonly start: number; readonly tasks: readonly Task[]; readonly alone: boolean }

type Hand = {
  readonly worker: Worker
  readonly busy: Chunk[]
  ready: boolean
  heard: number
  crashed?: string
  stopped?: string
}

type Shift = {
  readonly reply: (hand: Hand, start: number, drawn: readonly Drawn[]) => void
  readonly died: (hand: Hand, why: string) => void
  readonly fail: (error: Error) => void
}

const chunked = (tasks: readonly Task[], most: number): Chunk[] => {
  const chunks: Chunk[] = []
  let start = 0
  for (let index = 1; index <= tasks.length; index++) {
    if (index === tasks.length || index - start >= most || tasks[index]?.unit !== tasks[start]?.unit) {
      chunks.push({ start, tasks: tasks.slice(start, index), alone: false })
      start = index
    }
  }
  return chunks
}

const workerUrl = new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js", import.meta.url)

const slack = 600

const takesCode = new Set(["-e", "--eval", "-p", "--print", "--input-type"])

export const childArgv = (argv: readonly string[]): string[] => {
  const kept: string[] = []
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index] as string
    if (takesCode.has(flag)) index++
    else if (!/^(--input-type|--eval|--print)=/.test(flag) && flag !== "-pe") kept.push(flag)
  }
  return kept
}

const execArgv = childArgv(process.execArgv)

export const startCrew = (place: Place, size: number): Crew => {
  const hands: Hand[] = []
  const retired = new Set<Worker>()
  let shift: Shift | undefined
  let problem: Error | undefined
  const fail = (error: Error): void => {
    problem ??= error
    shift?.fail(error)
  }
  const hire = (count: number): Hand[] => {
    const hired: Hand[] = []
    while (hands.length < count) {
      const hand: Hand = { worker: new Worker(workerUrl, { workerData: { file: place.file, root: place.root }, execArgv }), busy: [], ready: false, heard: Date.now() }
      hand.worker.on("message", (reply: Reply) => {
        hand.heard = Date.now()
        if ("ready" in reply) hand.ready = true
        else if ("failed" in reply) fail(new SetupError(`could not load ${place.file} in a worker thread: ${reply.failed}`))
        else if ("start" in reply) shift?.reply(hand, reply.start, reply.drawn)
      })
      hand.worker.on("error", (error) => void (hand.crashed ??= message(error)))
      hand.worker.on("exit", (code) => {
        if (retired.has(hand.worker)) return
        hands.splice(hands.indexOf(hand), 1)
        if (!hand.ready) {
          fail(new SetupError(`a worker thread stopped while loading ${place.file} (exit code ${String(code)})${hand.crashed === undefined ? "" : `: ${hand.crashed}`}`))
          return
        }
        const why =
          hand.stopped ??
          (hand.crashed === undefined ? `draw ended its worker thread (exit code ${String(code)})` : `draw crashed its worker thread: ${hand.crashed}`)
        shift?.died(hand, why)
      })
      hands.push(hand)
      hired.push(hand)
    }
    return hired
  }
  const retire = (leaving: readonly Hand[]): Promise<unknown> => {
    for (const hand of leaving) retired.add(hand.worker)
    return Promise.all(leaving.map((hand) => hand.worker.terminate()))
  }
  hire(size)

  const run = async (tasks: readonly Task[], count: number, seconds = defaultSeconds): Promise<Drawn[]> => {
    const results = new Array<Drawn>(tasks.length)
    if (tasks.length === 0) return results
    if (problem !== undefined) throw problem
    hire(count)
    void retire(hands.splice(count))
    const queue = chunked(tasks, Math.ceil(tasks.length / (count * 4)))
    const lone: Chunk[] = []
    let done = 0
    let watch: NodeJS.Timeout | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        const settle = (chunk: Chunk, drawn: readonly Drawn[]): void => {
          drawn.forEach((each, offset) => (results[chunk.start + offset] = each))
          done += drawn.length
          if (done === tasks.length) resolve()
        }
        const send = (hand: Hand, chunk: Chunk): void => {
          try {
            hand.worker.postMessage({ start: chunk.start, tasks: chunk.tasks })
          } catch (error) {
            if (chunk.tasks.length > 1) {
              queue.unshift(...chunk.tasks.map((task, offset) => ({ start: chunk.start + offset, tasks: [task], alone: chunk.alone })))
              return
            }
            const unit = chunk.tasks[0]?.unit.id ?? ""
            settle(chunk, [{ error: `unit ${unit} or its look cannot cross to a worker thread: ${message(error)}` }])
            return
          }
          if (hand.busy.length === 0) hand.heard = Date.now()
          hand.busy.push(chunk)
        }
        const feed = (hand: Hand): void => {
          for (;;) {
            if (hand.busy.some((chunk) => chunk.alone)) return
            if (lone.length > 0 && hand.busy.length === 0) send(hand, lone.shift() as Chunk)
            else if (queue.length > 0 && hand.busy.length < 2) send(hand, queue.shift() as Chunk)
            else return
          }
        }
        const feedAll = (): void => {
          for (const hand of hire(count)) hand.heard = Date.now()
          for (const hand of [...hands]) feed(hand)
        }
        shift = {
          reply: (hand, start, drawn) => {
            const index = hand.busy.findIndex((chunk) => chunk.start === start)
            const [chunk] = hand.busy.splice(index, 1)
            if (chunk !== undefined) settle(chunk, drawn)
            if (done < tasks.length) feedAll()
          },
          died: (hand, why) => {
            for (const chunk of hand.busy.splice(0)) {
              if (chunk.alone) settle(chunk, chunk.tasks.map(() => ({ error: why })))
              else lone.push(...chunk.tasks.map((task, offset) => ({ start: chunk.start + offset, tasks: [task], alone: true })))
            }
            if (done < tasks.length) feedAll()
          },
          fail: reject,
        }
        const limit = seconds * 1000 + slack
        watch = setInterval(() => {
          const now = Date.now()
          for (const hand of hands) {
            if (hand.ready && hand.busy.length > 0 && hand.stopped === undefined && now - hand.heard > limit) {
              hand.stopped = `draw did not finish within timeoutSeconds, ${String(seconds)} s`
              void hand.worker.terminate()
            }
          }
        }, 250)
        feedAll()
      })
    } finally {
      clearInterval(watch)
      shift = undefined
    }
    return results
  }

  return { run, close: async () => void (await retire(hands.splice(0))) }
}
