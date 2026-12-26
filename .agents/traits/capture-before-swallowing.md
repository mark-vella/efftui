---
name: capture-before-swallowing
subject: Effect recovery handlers that convert a failure into success (`void`, a default, or a fallback value).
requirement: >-
  Before turning an unexpected Effect failure into `Effect.void`, a default, or
  a fallback value (through `Effect.catchTag`, `Effect.catchTags`, `Effect.catch`,
  `Effect.catchCause`, `Effect.orElseSucceed`, `Effect.ignore`, or similar),
  log or report the error inside the handler or in a preceding `Effect.tapError`
  / `Effect.tapCause` step in the same pipeline.
applicability: >-
  Does not apply to recovery from expected domain outcomes such as `NotFound`,
  `AlreadyExists`, or validation failures, or to handlers that re-fail with
  another typed error. When a public boundary redacts internal details before
  returning a response, capture the internal error with `Effect.tapError` first.
purpose: >-
  Silently discarding an operational failure hides production outages and makes
  degraded behavior impossible to diagnose.
---
```ts
// Capture before falling back
const settings = loadRemoteSettings(userId).pipe(
  Effect.tapError((error) => Effect.logWarning("Falling back to default settings", { userId, error })),
  Effect.orElseSucceed(() => defaultSettings),
)
```
