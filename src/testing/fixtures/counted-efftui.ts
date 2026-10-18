import { appendFileSync } from "node:fs"

import { runCli } from "@efftui/app/cli.ts"

const [runtime = "", program = "", counter = "", ...args] = process.argv

appendFileSync(counter, `${process.pid}\n`)

process.argv = [runtime, program, ...args]

runCli()
