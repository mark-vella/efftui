import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"

/** A source-owned revision, advanced atomically with its value, independent of shared-write attribution. */
export const ProjectionRevision = Schema.Int.pipe(Schema.brand("ProjectionRevision"))

export type ProjectionRevision = typeof ProjectionRevision.Type

export type Projection<A> = { readonly revision: ProjectionRevision; readonly value: A }

export type ProjectionRef<A> = SubscriptionRef.SubscriptionRef<Projection<A>>

const advanced = <A>(current: Projection<A>, value: A): Projection<A> =>
  Equal.equals(current.value, value) ? current : { revision: ProjectionRevision.make(current.revision + 1), value }

export const make = <A>(value: A) => SubscriptionRef.make({ revision: ProjectionRevision.make(0), value })

export const get = <A>(ref: ProjectionRef<A>) => SubscriptionRef.get(ref).pipe(Effect.map(({ value }) => value))

export const observations = <A>(ref: ProjectionRef<A>) => SubscriptionRef.changes(ref)

export const changes = <A>(ref: ProjectionRef<A>) => observations(ref).pipe(Stream.map(({ value }) => value))

export const set = <A>(ref: ProjectionRef<A>, value: A) =>
  SubscriptionRef.update(ref, (current) => advanced(current, value))

export const update = <A>(ref: ProjectionRef<A>, f: (value: A) => A) =>
  SubscriptionRef.update(ref, (current) => advanced(current, f(current.value)))

export const modifySome = <A, B>(ref: ProjectionRef<A>, f: (value: A) => readonly [B, Option.Option<A>]) =>
  SubscriptionRef.modifySome(ref, (current) => {
    const [result, value] = f(current.value)

    return [result, Option.map(value, (next) => advanced(current, next))]
  })

export const modifyEffect = <A, B, E, R>(
  ref: ProjectionRef<A>,
  f: (value: A) => Effect.Effect<readonly [B, A], E, R>,
) =>
  SubscriptionRef.modifyEffect(ref, (current) =>
    f(current.value).pipe(Effect.map(([result, value]) => [result, advanced(current, value)] as const)),
  )
