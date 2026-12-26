---
name: effect-test-must-be-able-to-fail
subject: Automated test cases (`it`, `test`, `it.effect`, `it.live`, `it.prop`).
requirement: >-
  Every test case must assert on an output, error, or end state produced by the
  code under test so that breaking or removing the behavior named in its title
  causes the test to fail. Do not write tests with no assertions, assertions
  that only inspect values or mocks constructed by the test itself, assertions
  that only verify facts TypeScript already guarantees, or assertions placed
  solely inside a loop over a collection that could be empty without asserting
  non-emptiness.
applicability: >-
  Applies to all unit, integration, and property tests.
purpose: >-
  Tests that cannot fail create false confidence and hide regressions during
  refactors.
---
```ts
// Assert non-empty before iterating so an empty result cannot pass vacuously
const items = yield* listOpenTasks()
assert.isTrue(items.length > 0)
for (const item of items) {
  assert.strictEqual(item.status, "open")
}
```
