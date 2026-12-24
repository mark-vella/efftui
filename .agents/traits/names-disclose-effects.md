---
name: names-disclose-effects
subject: Named functions, service operations, and exported Effect helpers.
requirement: >-
  Give functions and service operations names that accurately reflect their
  specific domain action and caller-visible effects. Avoid bare generic verbs
  (`resolve`, `process`, `handle`, `run`, `execute`, `manage`, `do`, `perform`,
  `apply`, `ensure`, `prepare`, `update`, `sync`) when a specific verb or verb
  pair describes the work, and do not give a function a read-only or pure name
  when its body performs a network call, persistent write or delete, process or
  fiber spawn, message send, error suppression, or cache mutation.
applicability: >-
  Does not apply to inline callbacks, short local helpers of roughly five lines
  or fewer, names fixed by an interface, framework, or library contract (such as
  `make`, `layer`, `of`, `fetch`, or `handler`), genuinely generic module-private
  primitives, or domain verbs with an established specific meaning in the
  codebase.
purpose: >-
  Callers should be able to predict side effects, writes, and failure handling
  from the symbol name without reading the full implementation.
---
```ts
// Prefer specific, effect-disclosing names
// resolve -> getCachedOrAcquireCredential
// runLogged -> logAndSuppressFailures
// applyDeliveryMutation -> loadMutateAndSaveDeliverySlot
```
