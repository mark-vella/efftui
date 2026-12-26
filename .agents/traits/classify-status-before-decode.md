---
name: classify-status-before-decode
subject: Outbound HTTP client calls that read or decode a response body.
requirement: >-
  Check or classify the HTTP response status (for example via
  `HttpClientResponse.filterStatusOk` on the client or response, or an explicit
  status match) before decoding the body into a success schema or parsing it as
  JSON, and read a response body at most once.
applicability: >-
  Applies to outbound HTTP client code. Does not apply when the client or
  response is already piped through `filterStatusOk`, or when decoding a
  dedicated error schema exclusively on non-success statuses.
purpose: >-
  Decoding an error payload with a success schema turns upstream HTTP failures
  into misleading parse errors, and reading a response stream twice fails or
  returns empty data.
---
```ts
const response = yield* client.execute(request).pipe(
  Effect.flatMap(HttpClientResponse.filterStatusOk),
)
const payload = yield* HttpClientResponse.schemaBodyJson(PayloadSchema)(response)
```
