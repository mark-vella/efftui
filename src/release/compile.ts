import { ChildProcess } from "effect/process"

import type { Target } from "./targets.ts"

export const compileCommand = (input: {
  readonly cwd: string
  readonly entry: string
  readonly target: Target
  readonly outfile: string
  readonly metafile: string
}) =>
  ChildProcess.make(
    process.execPath,
    [
      "build",
      "--compile",
      "--no-compile-autoload-bunfig",
      "--no-compile-autoload-dotenv",
      `--target=${input.target.bunTarget}`,
      `--metafile=${input.metafile}`,
      "--outfile",
      input.outfile,
      input.entry
    ],
    { cwd: input.cwd }
  )
