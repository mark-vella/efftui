// at: ./bad.ts
// expect: effectrc/no-manual-tagged-type x1
interface Ready {
  readonly _tag: "Ready"
  readonly port: number
}

// at: ./good.ts
// accept: effectrc/no-manual-tagged-type
import * as Schema from "effect/Schema"

const Ready = Schema.TaggedStruct("Ready", { port: Schema.Number })
type Ready = typeof Ready.Type
