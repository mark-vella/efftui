---
name: explicit-tagged-error-translation
subject: Code that translates or recovers from expected Effect failures with
  `_tag` discriminants, including public adapters that map internal errors to a
  public contract.
requirement: Translation handles each known source error by its tag with
  `Effect.catchTag` or `Effect.catchTags`, passes an already-correct application
  error through by failing with the same value, and leaves unhandled tags in the
  inferred error channel so a new failure type produces a type error until its
  policy is chosen. The policy for a tag is a domain error the caller can act on
  or, when no caller can, `Effect.die` for that tag alone.
applicability: "`Effect.mapError` remains appropriate when the whole error
  channel intentionally has one meaning and no tag-specific policy is lost.
  `instanceof` branches, broad `mapError`, and catch-all handlers do not
  distinguish tagged expected failures."
purpose: Forces an explicit decision about classification, message, status,
  context, and recovery for every new failure.
---
```ts
operation.pipe(
  // The caller can wait and retry, so this reason gets a name.
  Effect.catchReason("SqlError", "LockTimeoutError", (cause) => WorkspaceBusy.make({ workspaceId, cause })),
  Effect.catchTags({
    WorkspaceRegistrationConflict: (error) => error,
    SchemaError: Effect.die,
    SqlError: Effect.die,
  }),
);
```