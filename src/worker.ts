import { parentPort, workerData } from "node:worker_threads"
import { loadAt } from "./config.ts"
import { defaultSeconds, drawChunk, message, type Task } from "./draw.ts"

const port = parentPort
if (port === null) throw new Error("skiair's worker runs only as a worker thread")
const { file, root } = workerData as { readonly file: string; readonly root: string }

try {
  const { config } = await loadAt({ file, root })
  const inFlight = config.concurrency ?? 8
  const limit = (config.timeoutSeconds ?? defaultSeconds) * 1000
  let heard = Date.now()
  const tick = (): void => {
    if (Date.now() - heard < 500) return
    heard = Date.now()
    port.postMessage({ tick: true })
  }
  port.on("message", (job: { readonly start: number; readonly tasks: readonly Task[] }) => {
    void drawChunk(config.adapter, root, job.tasks, inFlight, limit, tick).then((drawn) => {
      try {
        port.postMessage({ start: job.start, drawn })
      } catch (error) {
        const failed = { error: `the drawing cannot cross back from its worker thread: ${message(error)}` }
        port.postMessage({ start: job.start, drawn: job.tasks.map(() => failed) })
      }
    })
  })
  port.postMessage({ ready: true })
} catch (error) {
  port.postMessage({ failed: message(error) })
}
