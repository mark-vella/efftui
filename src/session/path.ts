import { Array, String } from "effect"
import type { Path } from "effect"

const segmentsOf = (path: Path.Path, directory: string) =>
  Array.filter(String.split(path.resolve(directory), path.sep), String.isNonEmpty)

/** Whether `directory` is `sessionCwd` or inside it, compared by path segments. */
export const isWithin = (path: Path.Path, sessionCwd: string, directory: string) => {
  const session = segmentsOf(path, sessionCwd)

  return Array.makeEquivalence(String.Equivalence)(Array.take(segmentsOf(path, directory), session.length), session)
}
