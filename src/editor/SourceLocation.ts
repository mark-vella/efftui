import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const Position = Schema.Int.check(Schema.isGreaterThan(0))

export type SourceLocation = typeof SourceLocation.Type

/** A place in a source file; `line` and `column` count from 1. */
export const SourceLocation = Schema.Struct({ path: Schema.NonEmptyString, line: Position, column: Position })

export const locationLabel = (location: SourceLocation) => `${location.path}:${location.line}:${location.column}`

const fileName = (path: string) =>
  Function.pipe(
    path.split(/[\\/]/),
    Array.last,
    Option.getOrElse(() => path),
  )

export const shortLocationLabel = (location: SourceLocation) =>
  `${fileName(location.path)}:${location.line}:${location.column}`
