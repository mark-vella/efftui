---
name: no-network-in-transactions
subject: Database transaction bodies (`withTransaction`, `sql.withTransaction`, `db.transaction`, or similar wrappers).
requirement: >-
  Keep database transaction bodies strictly to database reads and writes. Do not
  perform HTTP, SDK, or model-provider calls, publish or send external messages,
  or sleep and retry with backoff inside a transaction; perform external I/O
  before the transaction starts or after it commits (for example via an outbox
  record).
applicability: >-
  Applies to application and service code executing inside a database
  transaction. Does not apply to transaction bodies that only read and write the
  database.
purpose: >-
  External latency and retries inside a transaction hold database connections
  and row locks open, causing pool exhaustion, deadlocks, and unrollbackable
  side effects when the transaction aborts.
---
```ts
// Instead of calling HTTP inside the transaction, commit state first and call after
const order = yield* sql.withTransaction(insertPendingOrder(input))
yield* paymentGateway.charge(order)
```
