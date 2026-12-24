// at: ./bad.ts
// expect: effectrc/no-hand-rolled-hex x1
export const hex = (bytes: ReadonlyArray<number>): string =>
  bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")

// at: ./good.ts
// accept: effectrc/no-hand-rolled-hex
import * as Hex from "effect/encoding/Hex"

export const hex = (bytes: Uint8Array): string => Hex.encode(bytes)
