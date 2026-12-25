import * as Option from "effect/Option"
import * as ChildProcess from "effect/process/ChildProcess"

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
        onSome: (libc) => [`--define=process.env.OPENTUI_LIBC="${libc}"`],
      }),
      `--metafile=${input.metafile}`,
      "--outfile",
      input.outfile,
      input.entry,
    ],
    { cwd: input.cwd, forceKillAfter: "5 seconds" },
  )
