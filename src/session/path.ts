import * as Array from "effect/Array"
import * as Function from "effect/Function"
import type * as Path from "effect/Path"
import * as String from "effect/String"

const segmentsOf = (path: Path.Path, directory: string) =>
  Function.pipe(path.resolve(directory), String.split(path.sep), Array.filter(String.isNonEmpty))

/** Whether `directory` is `sessionCwd` or inside it, compared by path segments. */
export const isWithin = (access: {
  readonly path: Path.Path
  readonly sessionCwd: string
  readonly directory: string
}) => {
  const session = segmentsOf(access.path, access.sessionCwd)

  return Array.makeEquivalence(String.Equivalence)(
    Array.take(segmentsOf(access.path, access.directory), session.length),
    session,
  )
}
