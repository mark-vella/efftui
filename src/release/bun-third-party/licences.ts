import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Formatter from "effect/Formatter"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Result from "effect/Result"

import { familyOfLicence } from "./copyleft.ts"
import { UnknownLicence } from "./error.ts"
import { licenceIds } from "./expression.ts"
import type { LicenceToken } from "./expression.ts"
import type { LicenceIdentifier } from "./schema.ts"

/**
 * The permissive SPDX licences the scan meets at the pinned Bun release, each with its rating on Blue Oak Council's
 * license list (version 16). An identifier outside this list, the exceptions below and every copyleft family stops the
 * generator.
 */
export const permissiveLicences: Record.ReadonlyRecord<string, string> = {
  "Apache-2.0": "Silver",
  "BSD-2-Clause": "Silver",
  ISC: "Silver",
  MIT: "Silver",
  "BSD-3-Clause": "Bronze",
  "CC0-1.0": "Bronze",
  "MIT-0": "Bronze",
  OpenSSL: "Bronze",
  "Unicode-3.0": "Bronze",
  "Unicode-DFS-2016": "Bronze",
  Unlicense: "Bronze",
  Zlib: "Bronze",
  IJG: "Lead",
  blessing: "Lead",
}

/**
 * The SPDX licence exceptions the scan meets after `WITH`, each a permission added to the licence it follows, with its
 * name in the SPDX License List (license-list-data v3.29.0).
 */
export const licenceExceptions: Record.ReadonlyRecord<string, string> = {
  "GCC-exception-2.0": "GCC Runtime Library exception 2.0",
  "GCC-exception-3.1": "GCC Runtime Library exception 3.1",
  "LLVM-exception": "LLVM Exception",
}

const listed = (allowlist: Record.ReadonlyRecord<string, string>, id: string) =>
  Function.pipe(
    allowlist,
    Record.keys,
    Array.findFirst((key) => key.toLowerCase() === id.toLowerCase()),
  )

/** What an identifier is: a copyleft family's, an allowed permissive licence or exception, or none of them. */
export const classifyLicence = (token: LicenceToken) =>
  token.exception
    ? Option.map(listed(licenceExceptions, token.id), (id): LicenceIdentifier => ({ id, kind: "exception" }))
    : familyOfLicence(token.id).pipe(
        Option.map((family): LicenceIdentifier => ({ id: token.id, kind: "copyleft", family })),
        Option.orElse(() =>
          Option.map(listed(permissiveLicences, token.id), (id): LicenceIdentifier => ({ id, kind: "permissive" })),
        ),
      )

const identifierOrder = Order.combine(
  Order.mapInput(Order.String, (identifier: LicenceIdentifier) => identifier.id),
  Order.mapInput(Order.String, (identifier: LicenceIdentifier) => identifier.kind),
)

/**
 * Every identifier in the SPDX expressions the scan met, classified. Fails with each place that names an identifier
 * no list or family knows, and with each place whose statement is not wholly an SPDX expression.
 */
export const licenceCensus = Effect.fnUntraced(function* (
  met: ReadonlyArray<{ readonly where: string; readonly expression: string }>,
) {
  const read = Array.map(met, (place) => ({ ...place, tokens: licenceIds(place.expression) }))

  const classified = Array.flatMap(read, (place) =>
    Function.pipe(
      place.tokens,
      Option.getOrElse(() => []),
      Array.map((token) => ({ where: place.where, token, identifier: classifyLicence(token) })),
    ),
  )

  const unread = Array.filterMap(read, (place) =>
    Option.isNone(place.tokens)
      ? Result.succeed(`${place.where} ${Formatter.formatJson(place.expression)}`)
      : Result.failVoid,
  )

  const unknown = [
    ...unread,
    ...Array.filterMap(classified, (named) =>
      Option.isNone(named.identifier) ? Result.succeed(`${named.where} ${named.token.id}`) : Result.failVoid,
    ),
  ]

  const known = Function.pipe(
    classified,
    Array.map((named) => named.identifier),
    Array.getSomes,
  )

  const identifiers = Array.dedupeWith(
    Array.sort(known, identifierOrder),
    (a: LicenceIdentifier, b: LicenceIdentifier) => a.id === b.id && a.kind === b.kind,
  )

  if (Array.isReadonlyArrayNonEmpty(unknown)) {
    const distinct = Array.dedupe(unknown)

    return yield* UnknownLicence.make({ identifiers: Array.sort(distinct, Order.String) })
  }

  return identifiers
})
