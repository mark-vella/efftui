import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as String from "effect/String"
import * as ChildProcess from "effect/process/ChildProcess"

import { CommandFailed } from "@efftui/release/error.ts"
import { output, tail } from "@efftui/release/process.ts"

import * as Copyleft from "./copyleft.ts"
import type { CopyleftHit } from "./schema.ts"

export type ScannedTree = {
  readonly tree: string
  readonly source: string
  readonly paths: ReadonlyArray<string>
  readonly hits: ReadonlyArray<CopyleftHit>
  readonly licences: ReadonlyArray<{ readonly path: string; readonly expression: string }>
}

const dep5 = [".reuse/dep5", "debian/copyright"]

const machineReadableLicences = Effect.fnUntraced(function* (file: string, relative: string) {
  const fs = yield* FileSystem.FileSystem

  if (!(yield* fs.exists(file))) {
    return []
  }

  const text = yield* fs.readFileString(file)

  if (!/^Format:.*copyright-format\/1\.0/.test(text)) {
    return []
  }

  return Array.map(Array.fromIterable(text.matchAll(/^License:[ \t]*(\S.*)$/gm)), (field) => ({
    path: relative,
    expression: field[1] ?? "",
  }))
})

const hitOrder = Order.combine(
  Order.mapInput(Order.String, (hit: CopyleftHit) => hit.path),
  Order.mapInput(Order.String, (hit: CopyleftHit) => hit.family),
)

/**
 * Every text file under `directory` that `copyleftPattern` matches, with the family of each match and the versions of
 * that licence the file states, and every SPDX expression the tree states: in an SPDX tag, or in a `License:` field of
 * a machine-readable `.reuse/dep5` or `debian/copyright` at its root. `tracked` searches the files git tracks in a
 * checkout, limited to `paths`; `files` searches every file in a plain directory.
 */
export const scanTree = Effect.fn("BunThirdParty.scanTree")(function* (input: {
  readonly tree: string
  readonly source: string
  readonly directory: string
  readonly mode: "tracked" | "files"
  readonly paths?: ReadonlyArray<string> | undefined
}) {
  const { tree, source, directory, mode, paths = [] } = input

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  yield* Effect.annotateCurrentSpan({ tree })

  const index = mode === "files" ? ["--no-index", "--no-exclude-standard"] : []

  const result = yield* output(
    ChildProcess.make(
      "git",
      ["-C", directory, "grep", ...index, "-I", "-i", "-o", "-z", "-E", "-e", Copyleft.copyleftPattern, "--", ...paths],
      { forceKillAfter: "5 seconds" },
    ),
  ).pipe(
    Effect.mapError((cause) => CommandFailed.make({ command: "git grep", detail: cause.message, cause })),
    Effect.filterOrFail(
      (grepped) => grepped.exitCode <= 1,
      (grepped) => CommandFailed.make({ command: "git grep", detail: `${directory}: ${tail(grepped.stderr)}` }),
    ),
  )

  const matches = Function.pipe(
    result.stdout,
    String.split("\n"),
    Array.map((line) => {
      const [file, phrase = ""] = String.split(line, "\0")

      return { file, phrase, tag: Option.fromNullishOr(Copyleft.spdxTagExpression.exec(phrase)?.[1]) }
    }),
  )

  const tagged = Function.pipe(
    matches,
    Array.map((found) => Option.map(found.tag, (expression) => ({ path: found.file, expression }))),
    Array.getSomes,
  )

  const matched = Array.flatMap(matches, (found) => {
    const families = Option.match(found.tag, {
      onNone: () => Copyleft.familiesOfPhrase(found.phrase),
      onSome: (expression) => Array.union(Copyleft.familiesOfLicence(expression), Copyleft.familiesInText(expression)),
    })

    return Array.map(families, (family) => ({ path: found.file, family }))
  })

  const declared = yield* Array.isReadonlyArrayEmpty(paths)
    ? Effect.forEach(dep5, (file) => machineReadableLicences(path.join(directory, file), file), {
        concurrency: 1,
      })
    : Effect.succeed([])

  const hits = yield* Effect.forEach(
    Array.dedupeWith(matched, (a, b) => a.path === b.path && a.family === b.family),
    (hit) =>
      Effect.map(fs.readFile(path.join(directory, hit.path)), (bytes): CopyleftHit => {
        const versions = Copyleft.versionsIn(new TextDecoder().decode(bytes), hit.family)

        return Array.isReadonlyArrayNonEmpty(versions) ? { ...hit, versions } : hit
      }),
    { concurrency: 1 },
  )

  const scanned: ScannedTree = {
    tree,
    source,
    paths,
    hits: Array.sort(hits, hitOrder),
    licences: [...tagged, ...Array.flatten(declared)],
  }

  return scanned
})
