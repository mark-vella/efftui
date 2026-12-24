---
name: caches-built-once-by-owner
subject: Caches and memoized effects in Effect services and modules.
requirement: >-
  Construct caches and memos (`Cache.make`, `Cache.makeWith`, `Effect.cached`,
  `Effect.cachedWithTTL`, or a memoizing `Map`) once when building the owning
  layer, service constructor, or module-level value, never inside an operation
  that runs per call (`effectrc/no-per-call-cache-construction` enforces `Cache.make`
  and `Effect.cached*` inside `Effect.fn`). Do not hand-build a TTL or
  in-flight deduplication cache from a `Map` plus timestamps, timers, or stored
  promises; use Effect's `Cache` or `Effect.cached*` APIs instead.
applicability: >-
  Applies to stateful caches and memos. Does not apply to stateless encoders or
  decoders such as `TextEncoder`, or to caches constructed once in a layer or
  `make<Capability>` constructor and shared across calls.
purpose: >-
  Per-call caches never hit and leak work, while hand-rolled `Map`/promise
  caches mishandle eviction, stampedes, fiber interruption, and `TestClock`.
---
```ts
// Build once inside make<Capability>, share across operations
export const makeProfileStore = Effect.gen(function* () {
  const cache = yield* Cache.make({ capacity: 256, timeToLive: "5 minutes", lookup: fetchProfile })

  return ProfileStore.of({
    getProfile: (id) => Cache.get(cache, id),
  })
})
```
