import * as Array from "effect/Array"
import type * as Path from "effect/Path"
import * as String from "effect/String"

const segmentsOf = (path: Path.Path, directory: string) =>
  Array.filter(String.split(path.resolve(directory), path.sep), String.isNonEmpty)

/** Whether `directory` is `sessionCwd` or inside it, compared by path segments. */
export const isWithin = ({
  path,
  sessionCwd,
  directory,
}: {
  readonly path: Path.Path
  readonly sessionCwd: string
  readonly directory: string
}) => {
  const session = segmentsOf(path, sessionCwd)

  return Array.makeEquivalence(String.Equivalence)(Array.take(segmentsOf(path, directory), session.length), session)
}
