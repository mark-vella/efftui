import * as Schema from "effect/Schema"

export type SurfaceId = typeof SurfaceId.Type

export const SurfaceId = Schema.Literals([
  "clients",
  "tracer",
  "metrics",
  "context",
  "span-stack",
  "fibers",
  "breakpoints",
])

export type Surface = {
  readonly sectionLabel: string
  readonly title: string
}

export const surfaces = {
  clients: { sectionLabel: "Clients", title: "Clients" },
  tracer: { sectionLabel: "Tracer", title: "Tracer" },
  metrics: { sectionLabel: "Metrics", title: "Metrics" },
  context: { sectionLabel: "Context", title: "Effect Context" },
  "span-stack": { sectionLabel: "Stack", title: "Span Stack" },
  fibers: { sectionLabel: "Fibers", title: "Fibers" },
  breakpoints: { sectionLabel: "Breakpoints", title: "Breakpoints" },
} as const satisfies Record<SurfaceId, Surface>

export const surfaceOrder = SurfaceId.literals
