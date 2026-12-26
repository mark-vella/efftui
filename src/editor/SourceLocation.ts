import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const Position = Schema.Int.check(Schema.isGreaterThan(0))

/** A place in a source file; `line` and `column` count from 1. */
export const SourceLocation = Schema.Struct({ path: Schema.NonEmptyString, line: Position, column: Position })

export type SourceLocation = typeof SourceLocation.Type

export const locationLabel = ({ path, line, column }: SourceLocation) => `${path}:${line}:${column}`

const fileName = (path: string) => Option.getOrElse(Array.last(path.split(/[\\/]/)), () => path)

export const shortLocationLabel = ({ path, line, column }: SourceLocation) => `${fileName(path)}:${line}:${column}`
