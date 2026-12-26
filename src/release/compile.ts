import { Option } from "effect"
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
      ...Option.match(input.target.libc, {
        onNone: () => [],
        onSome: (libc) => [`--define=process.env.OPENTUI_LIBC=${JSON.stringify(libc)}`],
      }),
      `--metafile=${input.metafile}`,
      "--outfile",
      input.outfile,
      input.entry,
    ],
    { cwd: input.cwd },
  )
