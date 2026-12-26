import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"

export const Consumer = Schema.Struct({ kind: Schema.Literals(["tui", "agent"]), name: Schema.NonEmptyString })

export type Consumer = typeof Consumer.Type

export const consumerLabel = ({ kind, name }: Consumer) => `${kind}:${name}`

/** A consumer written as its label, `<kind>:<name>`, such as `agent:claude` or `tui:efftui@4242`. */
export const ConsumerFromLabel = Schema.TemplateLiteralParser([
  Schema.Literals(["tui", "agent"]),
  ":",
  Schema.NonEmptyString,
]).pipe(
  Schema.decodeTo(
    Consumer,
    SchemaTransformation.transform({
      decode: ([kind, , name]) => ({ kind, name }),
      encode: ({ kind, name }) => [kind, ":", name] as const,
    }),
  ),
)

export const tuiConsumer: Consumer = { kind: "tui", name: `efftui@${process.pid}` }

export const serveConsumer: Consumer = { kind: "tui", name: "serve" }

/** The consumer an HTTP write is attributed to when it does not name one. */
export const unnamedAgent: Consumer = { kind: "agent", name: "unnamed" }
