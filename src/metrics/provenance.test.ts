import { describe, expect, test } from "bun:test"
import * as DateTime from "effect/DateTime"
import * as Option from "effect/Option"

import { ClientId } from "@efftui/devtools/domain.ts"

import { PollingStatus } from "./polling.ts"
import { freshness, freshnessText } from "./provenance.ts"

const client = ClientId.make(1)

const at = (millis: number) => Option.some(DateTime.makeUnsafe(millis))

describe("freshness", () => {
  const cases = [
    ["idle", PollingStatus.cases.Idle.make({}), Option.none(), "idle - no active client"],
    [
      "polling before the first reply",
      PollingStatus.cases.Polling.make({ clientId: client }),
      Option.none(),
      "waiting for the first reply",
    ],
    [
      "stalled after a reply",
      PollingStatus.cases.Stalled.make({ clientId: client }),
      at(1000),
      "stalled - no reply for 2.5s",
    ],
    [
      "stalled before any reply",
      PollingStatus.cases.Stalled.make({ clientId: client }),
      Option.none(),
      "stalled - no reply yet",
    ],
  ] as const

  for (const [name, status, lastPoll, text] of cases) {
    test(`${name} reads "${text}"`, () => {
      expect(freshnessText(freshness(status, lastPoll, at(3500)))).toEqual(Option.some(text))
    })
  }

  test("polling after a reply has no freshness note, however long ago the reply was", () => {
    const live = freshness(PollingStatus.cases.Polling.make({ clientId: client }), at(0), at(3_600_000))

    expect(freshnessText(live)).toEqual(Option.none())
  })
})
