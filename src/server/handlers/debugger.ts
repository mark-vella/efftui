import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"

import { DebugAuthority, RemoteLeaseAdmission } from "@efftui/debugger/DebugAuthority.ts"
import { SpanFrame } from "@efftui/debugger/EffectDebugger.ts"
import type { FiberInfo, Variable } from "@efftui/debugger/EffectDebugger.ts"
import { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"
import { consumerLabel, LeaseNotHeld } from "@efftui/debugger/domain.ts"
import type { Consumer, LeaseToken } from "@efftui/debugger/domain.ts"
import { Api } from "@efftui/server/Api.ts"
import * as DebuggerApi from "@efftui/server/DebuggerApi.ts"
import { clippedCount, clipText, encodedSize, fit, ResponseByteBudget } from "@efftui/server/budget.ts"
import type { Clipped } from "@efftui/server/budget.ts"
import { EventStreamConsumers } from "@efftui/server/events.ts"
import * as DebuggerErrors from "@efftui/server/handlers/debugger-errors.ts"
import { unnamedAgent } from "@efftui/session/consumer.ts"

const leaseOf = (headers: { readonly [DebuggerApi.LeaseHeader]?: LeaseToken | undefined }) =>
  Option.fromUndefinedOr(headers[DebuggerApi.LeaseHeader])

const clippedVariable = ({ name, value }: Variable): Clipped<DebuggerApi.VariableView> => {
  const clippedName = clipText(name)
  const display = clipText(value.display)

  return {
    value: { name: clippedName.value, value: { ...value, display: display.value } },
    clipped: clippedName.clipped + display.clipped,
  }
}

const valuesOf = <A>(clipped: ReadonlyArray<Clipped<A>>) => Array.map(clipped, ({ value }) => value)

const clippedFrame = SpanFrame.$match({
  Span: ({ spanId, traceId, name, location, attributes }): Clipped<DebuggerApi.SpanFrameView> => {
    const clippedName = clipText(name)
    const clippedAttributes = Array.map(attributes, clippedVariable)

    return {
      value: DebuggerApi.SpanFrameView.cases.Span.make({
        spanId,
        traceId,
        name: clippedName.value,
        location,
        attributes: valuesOf(clippedAttributes),
      }),
      clipped: clippedName.clipped + clippedCount(clippedAttributes),
    }
  },
  ExternalSpan: ({ spanId, traceId }): Clipped<DebuggerApi.SpanFrameView> => ({
    value: DebuggerApi.SpanFrameView.cases.ExternalSpan.make({ spanId, traceId }),
    clipped: 0,
  }),
})

const clippedFiber = (fiber: FiberInfo): Clipped<DebuggerApi.FiberView> => {
  const attributes = Array.map(fiber.attributes, clippedVariable)

  return { value: { ...fiber, attributes: valuesOf(attributes) }, clipped: clippedCount(attributes) }
}

const variableSize = encodedSize(DebuggerApi.VariableView)

const frameSize = encodedSize(DebuggerApi.SpanFrameView)

const fiberSize = encodedSize(DebuggerApi.FiberView)

const fitted = <A>(items: ReadonlyArray<Clipped<A>>, size: (item: A) => number) =>
  fit({ items, limit: items.length, budget: ResponseByteBudget, size })

const captureList = <A>(
  items: ReadonlyArray<A>,
  detail: typeof DebuggerApi.CaptureDetail.Type | undefined,
  clip: (item: A) => Clipped<A>,
  size: (item: A) => number,
) =>
  detail === "complete"
    ? {
        items,
        meta: {
          limit: items.length,
          total: items.length,
          returned: items.length,
          truncated: false,
          byteBudgetReached: false,
          clippedValues: 0,
        },
      }
    : fitted(Array.map(items, clip), size)

const unstreamedClaim = {
  lease: Effect.logWarning("A TUI claim from a consumer with no open event stream: lease"),
  attach: Effect.logWarning("A TUI claim from a consumer with no open event stream: attach"),
  agentControlOn: Effect.logWarning("A TUI claim from a consumer with no open event stream: agent control on"),
  agentControlOff: Effect.logWarning("A TUI claim from a consumer with no open event stream: agent control off"),
}

export const DebuggerHandlers = HttpApiBuilder.group(
  Api,
  "debugger",
  Effect.fn(function* (handlers) {
    const authority = yield* DebugAuthority
    const consumers = yield* EventStreamConsumers

    const claimedBy = (consumer: Consumer | undefined, claim: keyof typeof unstreamedClaim) =>
      consumer === undefined || consumer.kind !== "tui"
        ? Effect.void
        : consumers
            .streaming(consumer)
            .pipe(
              Effect.flatMap((streaming) =>
                streaming
                  ? Effect.void
                  : unstreamedClaim[claim].pipe(Effect.annotateLogs({ "debugger.consumer": consumerLabel(consumer) })),
              ),
            )

    const holderOf = (lease: Option.Option<LeaseToken>) =>
      authority.renew(lease).pipe(
        Effect.andThen(authority.status),
        Effect.flatMap(({ controller }) =>
          controller.pipe(
            Option.map(({ consumer }) => consumer),
            Effect.fromOption(() => LeaseNotHeld.make({ lease: Option.none() })),
          ),
        ),
      )

    const consumerOf = (lease: Option.Option<LeaseToken>, named: Consumer | undefined) => {
      if (named !== undefined) {
        return Effect.succeed(named)
      }

      return Option.isSome(lease) ? holderOf(lease) : Effect.fail(DebuggerApi.ConsumerRequired.make({}))
    }

    return handlers
      .handle("status", () => authority.status)
      .handle("context", ({ headers, query }) =>
        authority.context(leaseOf(headers)).pipe(
          Effect.catchTags(DebuggerErrors.debuggerFailures),
          Effect.map(({ attachmentGeneration, pauseGeneration, value }) => {
            const { items, meta } = captureList(value, query.detail, clippedVariable, variableSize)

            return { attachmentGeneration, pauseGeneration, variables: items, meta }
          }),
        ),
      )
      .handle("spanStack", ({ headers, query }) =>
        authority.spanStack(leaseOf(headers)).pipe(
          Effect.catchTags(DebuggerErrors.debuggerFailures),
          Effect.map(({ attachmentGeneration, pauseGeneration, value }) => {
            const { items, meta } = captureList(value, query.detail, clippedFrame, frameSize)

            return { attachmentGeneration, pauseGeneration, frames: items, meta }
          }),
        ),
      )
      .handle("fibers", ({ headers, query }) =>
        authority.fibers(leaseOf(headers)).pipe(
          Effect.catchTags(DebuggerErrors.debuggerFailures),
          Effect.map(({ attachmentGeneration, pauseGeneration, value }) => {
            const { items, meta } = captureList(value, query.detail, clippedFiber, fiberSize)

            return { attachmentGeneration, pauseGeneration, fibers: items, meta }
          }),
        ),
      )
      .handle("reveal", ({ headers, query }) =>
        authority.reveal(leaseOf(headers)).pipe(
          Effect.catchTags(DebuggerErrors.debuggerFailures),
          Effect.map(({ attachmentGeneration, pauseGeneration, value }) => {
            const { items, meta } = captureList(value.values, query.detail, clippedVariable, variableSize)

            return { attachmentGeneration, pauseGeneration, location: value.location, values: items, meta }
          }),
        ),
      )
      .handle("object", ({ headers, params, query }) =>
        authority
          .children({ lease: leaseOf(headers), pauseGeneration: query.pauseGeneration, objectId: params.objectId })
          .pipe(
            Effect.catchTags(DebuggerErrors.inspectorFailures),
            Effect.map((variables) => {
              const { items, meta } = captureList(variables, query.detail, clippedVariable, variableSize)

              return { pauseGeneration: query.pauseGeneration, variables: items, meta }
            }),
          ),
      )
      .handle("acquire", ({ payload }) =>
        claimedBy(payload.consumer, "lease").pipe(
          Effect.andThen(authority.acquire(payload.consumer)),
          Effect.provideService(RemoteLeaseAdmission, true),
          Effect.map(({ lease, leaseGeneration, authorityId }) => ({
            leaseToken: lease,
            leaseGeneration,
            authorityId,
          })),
        ),
      )
      .handle("renew", ({ headers }) => authority.renew(Option.some(headers[DebuggerApi.LeaseHeader])))
      .handle("release", ({ headers }) => authority.release(Option.some(headers[DebuggerApi.LeaseHeader])))
      .handle(
        "attach",
        Effect.fnUntraced(function* ({ headers, payload }) {
          const lease = leaseOf(headers)

          const url = yield* Schema.decodeEffect(InspectorUrl)(payload.url).pipe(
            Effect.catchTag("SchemaError", () =>
              Effect.fail(DebuggerApi.InvalidInspectorUrl.make({ url: payload.url })),
            ),
          )

          const consumer = yield* consumerOf(lease, payload.consumer)

          yield* claimedBy(payload.consumer, "attach")

          const attached = yield* authority
            .attach({ consumer, lease, url })
            .pipe(Effect.provideService(RemoteLeaseAdmission, true), Effect.catchTags(DebuggerErrors.attachFailures))

          return {
            leaseToken: attached.lease,
            leaseGeneration: attached.leaseGeneration,
            authorityId: attached.authorityId,
            attachmentGeneration: attached.attachmentGeneration,
            dialect: attached.dialect,
            foundPauseOnDefects: attached.foundPauseOnDefects,
          } satisfies DebuggerApi.AttachView
        }),
      )
      .handle("detach", ({ headers }) => authority.detach(leaseOf(headers)))
      .handle("pause", ({ headers, payload }) =>
        authority
          .pause({ lease: leaseOf(headers), attachmentGeneration: payload.attachmentGeneration })
          .pipe(Effect.catchTags(DebuggerErrors.inspectorFailures)),
      )
      .handle("resume", ({ headers, payload }) =>
        authority
          .resume({ lease: leaseOf(headers), attachmentGeneration: payload.attachmentGeneration })
          .pipe(Effect.catchTags(DebuggerErrors.inspectorFailures)),
      )
      .handle("interrupt", ({ headers, params, payload }) =>
        authority
          .interrupt({
            lease: leaseOf(headers),
            attachmentGeneration: payload.attachmentGeneration,
            pauseGeneration: payload.pauseGeneration,
            fiberId: params.fiberId,
          })
          .pipe(Effect.catchTags(DebuggerErrors.interruptFailures)),
      )
      .handle("pauseOnDefects", ({ headers, payload }) =>
        authority
          .setPauseOnDefects({
            lease: leaseOf(headers),
            attachmentGeneration: payload.attachmentGeneration,
            enabled: payload.enabled,
          })
          .pipe(Effect.catchTags(DebuggerErrors.debuggerFailures)),
      )
      .handle("agentControl", ({ headers, payload }) => {
        const consumer = headers[DebuggerApi.ConsumerHeader] ?? unnamedAgent

        return consumer.kind === "tui"
          ? claimedBy(consumer, payload.enabled ? "agentControlOn" : "agentControlOff").pipe(
              Effect.andThen(authority.setAgentControl({ enabled: payload.enabled, by: consumer })),
            )
          : Effect.fail(DebuggerApi.AgentControlReserved.make({ consumer }))
      })
  }),
)
