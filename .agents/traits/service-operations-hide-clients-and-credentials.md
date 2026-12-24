---
name: service-operations-hide-clients-and-credentials
subject: Public operations on Effect services (`Context.Service` interfaces and implementations).
requirement: >-
  Keep Effect service operation inputs and outputs in domain types. Do not
  accept or return raw HTTP or SDK clients, database rows or query-builder
  objects, low-level connections, bearer tokens, or credentials across a public
  service interface; encapsulate transport clients, storage rows, and
  credentials inside the service layer and expose domain operations instead.
applicability: >-
  Applies to public service interfaces and implementations. Does not apply to
  non-exported internal adapter helpers or dedicated auth/credential services
  whose domain responsibility is issuing or rotating redacted credentials.
purpose: >-
  Leaking infrastructure handles or credentials through service contracts
  couples callers to transport details, weakens redaction boundaries, and makes
  boundary faking harder.
---
```ts
// Expose domain values, not raw clients, rows, or tokens
export interface IBillingGateway {
  readonly chargeInvoice: (invoice: Invoice) => Effect.Effect<ChargeReceipt, BillingDeclined | BillingUnavailable>
}
```
