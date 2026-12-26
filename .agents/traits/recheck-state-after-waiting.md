---
name: recheck-state-after-waiting
subject: Code that reads shared state, waits, and then writes or decides from
  what it read.
requirement: "Do not write or decide from a value of shared state that was read
  before a wait. Decide and write in one step with `Ref.modify`, hold the state
  for the whole step with `SynchronizedRef.modifyEffect` when other callers may
  queue behind it, or record the wait as a phase of its own and decide again
  from the current state when the answer arrives."
applicability: "A wait is anything that lets another fiber run: a request, a
  query, a sleep, a queue, a lock. Does not apply to state only one fiber can
  reach. For rows in a database the same rule is a conditional write; see
  guarded-conditional-writes."
purpose: Another caller can change the state during the wait, and writing the
  old value silently undoes its work.
---
```diff
-const seat = yield* Ref.get(seats)
-yield* bank.pay(buyer)
-yield* Ref.set(seats, SeatState.Sold({ by: buyer })) // the hold may have expired
+yield* send(SeatCommand.StartPayment({ by: buyer })) // now other commands see Paying
+yield* bank.pay(buyer)
+yield* send(SeatCommand.AcceptPayment({ by: buyer })) // decides from the state as it is now
```

Worked example with a test and a model: `.agents/guides/state-machines.md`.
