#!/usr/bin/env node
import { runCli } from "../dist/index.js"

for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {})

process.exitCode = await runCli(process.argv.slice(2), {
  out: (text) => console.log(text),
  err: (text) => console.error(text),
})
