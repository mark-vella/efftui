---
name: settle-errors-at-the-owning-layer
subject: Error channels where one package or layer calls another, such as a
  service interface, an adapter, a startup layer or a request handler.
requirement: "Each lower-level failure is settled by the first layer that knows
  what it means. It becomes a domain error when a caller can name what it would
  do differently (use another card, wait, fix the input), and a defect
  otherwise. A service interface names no storage, transport, platform or
  schema error in its error channel. Retry before settling, and settle whatever
  remains after the last retry the same way. Escalate one tag at a time once the
  channel holds a domain error, never with `Effect.orDie` over the whole
  channel. A function that turns every failure into a reply states its full
  return type, so a new domain error fails to compile there."
applicability: "Does not apply to a package whose contract is the technology
  itself (a SQL client, an HTTP client), to a private helper whose caller
  settles the error, or to a layer that recovers on purpose, such as a cache
  that falls back to memory. An outage a caller can wait out is a domain error
  with its own name, not a defect."
purpose: Callers see only failures they can act on, and changing a vendor or a
  database does not change the callers.
---
```diff
 export interface IOrders {
-  readonly find: (id: OrderId) => Effect.Effect<Order, OrderNotFound | SqlError | SchemaError>
+  readonly find: (id: OrderId) => Effect.Effect<Order, OrderNotFound>
 }

 const find = Effect.fn("Orders.find")((id: OrderId) =>
   selectOrder(id).pipe(
+    Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
   ),
 )
```

Worked example across three packages: `.agents/guides/settle-errors.md`.
