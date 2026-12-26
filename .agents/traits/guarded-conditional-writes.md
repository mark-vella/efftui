---
name: guarded-conditional-writes
subject: Persistence operations that update or insert a database row based on state read in an earlier statement.
requirement: >-
  Do not read a database row's state or existence and then conditionally insert
  or update that row in a separate unguarded statement. Express the invariant
  atomically in the database using a conditional `UPDATE ... WHERE` guarded on
  the expected prior state, an upsert (`ON CONFLICT`), a row lock (`SELECT ...
  FOR UPDATE`), or a check on the affected-row count.
applicability: >-
  Applies when a write's validity depends on previously read row state or
  existence. Does not apply to reads used solely to build a response without
  driving a conditional write.
purpose: >-
  Unguarded read-then-write sequences create check-then-act races under
  concurrent requests, leading to lost updates, duplicate claims, and broken
  state transitions.
---
```ts
// Guard the transition in SQL and verify the affected-row count
const updated = yield* sql`
  UPDATE jobs
  SET status = 'claimed', claimed_by = ${workerId}
  WHERE id = ${jobId} AND status = 'pending'
  RETURNING id
`
```
