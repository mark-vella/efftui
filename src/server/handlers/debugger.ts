import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"

import { DebugAuthority, RemoteLeaseAdmission } from "@efftui/debugger/DebugAuthority.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"
import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { Api } from "@efftui/server/Api.ts"
import * as DebuggerApi from "@efftui/server/DebuggerApi.ts"
import * as Budget from "@efftui/server/budget.ts"
import { EventStreamConsumers } from "@efftui/server/events.ts"
import * as DebuggerErrors from "@efftui/server/handlers/debugger-errors.ts"
import { unnamedAgent } from "@efftui/session/consumer.ts"

const leaseOf = (headers: { readonly [DebuggerApi.LeaseHeader]?: DebuggerDomain.LeaseToken | undefined }) =>
  Option.fromUndefinedOr(headers[DebuggerApi.LeaseHeader])

const clippedVariable = (variable: EffectDebugger.Variable): Budget.Clipped<DebuggerApi.VariableView> => {
  const clippedName = Budget.clipText(variable.name)
  const display = Budget.clipText(variable.value.display)

  return {
    value: { name: clippedName.value, value: { ...variable.value, display: display.value } },
    clipped: clippedName.clipped + display.clipped,
  }
}

const valuesOf = <A>(clipped: ReadonlyArray<Budget.Clipped<A>>) => Array.map(clipped, (entry) => entry.value)

const clippedFrame = EffectDebugger.SpanFrame.$match({
  Span: (span): Budget.Clipped<DebuggerApi.SpanFrameView> => {
    const clippedName = Budget.clipText(span.name)
    const clippedAttributes = Array.map(span.attributes, clippedVariable)

    return {
      value: DebuggerApi.SpanFrameView.cases.Span.make({
        spanId: span.spanId,
        traceId: span.traceId,
        name: clippedName.value,
        location: span.location,
        attributes: valuesOf(clippedAttributes),
      }),
      clipped: clippedName.clipped + Budget.clippedCount(clippedAttributes),
    }
  },
  ExternalSpan: (externalSpan): Budget.Clipped<DebuggerApi.SpanFrameView> => ({
    value: DebuggerApi.SpanFrameView.cases.ExternalSpan.make({
      spanId: externalSpan.spanId,
      traceId: externalSpan.traceId,
    }),
    clipped: 0,
  }),
})

const clippedFiber = (fiber: EffectDebugger.FiberInfo): Budget.Clipped<DebuggerApi.FiberView> => {
  const attributes = Array.map(fiber.attributes, clippedVariable)

  return { value: { ...fiber, attributes: valuesOf(attributes) }, clipped: Budget.clippedCount(attributes) }
}

const variableSize = Budget.encodedSize(DebuggerApi.VariableView)

const frameSize = Budget.encodedSize(DebuggerApi.SpanFrameView)

const fiberSize = Budget.encodedSize(DebuggerApi.FiberView)

const captureList = <A>(
  items: ReadonlyArray<A>,
  options: {
    readonly detail: typeof DebuggerApi.CaptureDetail.Type | undefined
    readonly clip: (item: A) => Budget.Clipped<A>
    readonly size: (item: A) => number
  },
) =>
  options.detail === "complete"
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
    : Budget.fit({
        items: Array.map(items, options.clip),
        limit: items.length,
        budget: Budget.ResponseByteBudget,
        size: options.size,
      })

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

    const warnOnUnstreamedClaim = (
      consumer: DebuggerDomain.Consumer | undefined,
      claim: keyof typeof unstreamedClaim,
    ) =>
      consumer === undefined || consumer.kind !== "tui"
        ? Effect.void
        : consumers
            .streaming(consumer)
            .pipe(
              Effect.flatMap((streaming) =>
                streaming
                  ? Effect.void
                  : unstreamedClaim[claim].pipe(
                      Effect.annotateLogs({ "debugger.consumer": DebuggerDomain.consumerLabel(consumer) }),
                    ),
              ),
            )

    const holderOf = (maybeLease: Option.Option<DebuggerDomain.LeaseToken>) =>
      authority.renew(maybeLease).pipe(
        Effect.andThen(authority.status),
        Effect.flatMap((status) =>
          status.controller.pipe(
            Option.map((held) => held.consumer),
            Effect.fromOption(() => DebuggerDomain.LeaseNotHeld.make({ lease: Option.none() })),
          ),
        ),
      )

    const consumerOf = (
      maybeLease: Option.Option<DebuggerDomain.LeaseToken>,
      named: DebuggerDomain.Consumer | undefined,
    ) => {
      if (named !== undefined) {
        return Effect.succeed(named)
      }

      return Option.isSome(maybeLease) ? holderOf(maybeLease) : DebuggerApi.ConsumerRequired.make({})
    }

    return handlers
      .handle("status", () => authority.status)
      .handle("context", (request) =>
        authority.context(leaseOf(request.headers)).pipe(
          Effect.catchTags(DebuggerErrors.debuggerFailures),
          Effect.map((read) => {
            const { items, meta } = captureList(read.value, {
              detail: request.query.detail,
              clip: clippedVariable,
              size: variableSize,
            })

            return {
              attachmentGeneration: read.attachmentGeneration,
              pauseGeneration: read.pauseGeneration,
              variables: items,
              meta,
            }
          }),
        ),
      )
      .handle("spanStack", (request) =>
        authority.spanStack(leaseOf(request.headers)).pipe(
          Effect.catchTags(DebuggerErrors.debuggerFailures),
          Effect.map((read) => {
            const { items, meta } = captureList(read.value, {
              detail: request.query.detail,
              clip: clippedFrame,
              size: frameSize,
            })

            return {
              attachmentGeneration: read.attachmentGeneration,
              pauseGeneration: read.pauseGeneration,
              frames: items,
              meta,
            }
          }),
        ),
      )
      .handle("fibers", (request) =>
        authority.fibers(leaseOf(request.headers)).pipe(
          Effect.catchTags(DebuggerErrors.debuggerFailures),
          Effect.map((read) => {
            const { items, meta } = captureList(read.value, {
              detail: request.query.detail,
              clip: clippedFiber,
              size: fiberSize,
            })

            return {
              attachmentGeneration: read.attachmentGeneration,
              pauseGeneration: read.pauseGeneration,
              fibers: items,
              meta,
            }
          }),
        ),
      )
      .handle("reveal", (request) =>
        authority.reveal(leaseOf(request.headers)).pipe(
          Effect.catchTags(DebuggerErrors.debuggerFailures),
          Effect.map((read) => {
            const { items, meta } = captureList(read.value.values, {
              detail: request.query.detail,
              clip: clippedVariable,
              size: variableSize,
            })

            return {
              attachmentGeneration: read.attachmentGeneration,
              pauseGeneration: read.pauseGeneration,
              location: read.value.location,
              values: items,
              meta,
            }
          }),
        ),
      )
      .handle("object", (request) =>
        authority
          .children({
            lease: leaseOf(request.headers),
            pauseGeneration: request.query.pauseGeneration,
            objectId: request.params.objectId,
          })
          .pipe(
            Effect.catchTags(DebuggerErrors.inspectorFailures),
            Effect.map((variables) => {
              const { items, meta } = captureList(variables, {
                detail: request.query.detail,
                clip: clippedVariable,
                size: variableSize,
              })

              return { pauseGeneration: request.query.pauseGeneration, variables: items, meta }
            }),
          ),
      )
      .handle("acquire", (request) =>
        warnOnUnstreamedClaim(request.payload.consumer, "lease").pipe(
          Effect.andThen(authority.acquire(request.payload.consumer)),
          Effect.provideService(RemoteLeaseAdmission, true),
          Effect.map((leased) => ({
            leaseToken: leased.lease,
            leaseGeneration: leased.leaseGeneration,
            authorityId: leased.authorityId,
          })),
        ),
      )
      .handle("renew", (request) => authority.renew(Option.some(request.headers[DebuggerApi.LeaseHeader])))
      .handle("release", (request) => authority.release(Option.some(request.headers[DebuggerApi.LeaseHeader])))
      .handle(
        "attach",
        Effect.fnUntraced(function* (request) {
          const maybeLease = leaseOf(request.headers)

          const url = yield* Function.pipe(
            request.payload.url,
            Schema.decodeEffect(InspectorUrl),
            Effect.catchTags({
              SchemaError: () => DebuggerApi.InvalidInspectorUrl.make({ url: request.payload.url }),
            }),
          )

          const consumer = yield* consumerOf(maybeLease, request.payload.consumer)

          yield* warnOnUnstreamedClaim(request.payload.consumer, "attach")

          const attached = yield* authority
            .attach({ consumer, lease: maybeLease, url })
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
      .handle("detach", (request) => authority.detach(leaseOf(request.headers)))
      .handle("pause", (request) =>
        authority
          .pause({ lease: leaseOf(request.headers), attachmentGeneration: request.payload.attachmentGeneration })
          .pipe(Effect.catchTags(DebuggerErrors.inspectorFailures)),
      )
      .handle("resume", (request) =>
        authority
          .resume({ lease: leaseOf(request.headers), attachmentGeneration: request.payload.attachmentGeneration })
          .pipe(Effect.catchTags(DebuggerErrors.inspectorFailures)),
      )
      .handle("interrupt", (request) =>
        authority
          .interrupt({
            lease: leaseOf(request.headers),
            attachmentGeneration: request.payload.attachmentGeneration,
            pauseGeneration: request.payload.pauseGeneration,
            fiberId: request.params.fiberId,
          })
          .pipe(Effect.catchTags(DebuggerErrors.interruptFailures)),
      )
      .handle("pauseOnDefects", (request) =>
        authority
          .setPauseOnDefects({
            lease: leaseOf(request.headers),
            attachmentGeneration: request.payload.attachmentGeneration,
            enabled: request.payload.enabled,
          })
          .pipe(Effect.catchTags(DebuggerErrors.debuggerFailures)),
      )
      .handle("agentControl", (request) => {
        const consumer = request.headers[DebuggerApi.ConsumerHeader] ?? unnamedAgent

        return consumer.kind === "tui"
          ? warnOnUnstreamedClaim(consumer, request.payload.enabled ? "agentControlOn" : "agentControlOff").pipe(
              Effect.andThen(authority.setAgentControl({ enabled: request.payload.enabled, by: consumer })),
            )
          : DebuggerApi.AgentControlReserved.make({ consumer })
      })
  }),
)
