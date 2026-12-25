import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Console from "effect/Console"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as HashMap from "effect/HashMap"
import * as Match from "effect/Match"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import { cpus } from "node:os"

import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import { SpanTreeSync, SpanTreeVersion } from "@efftui/server/Api.ts"
import { encodedSpanTreeSync } from "@efftui/server/span-sync.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

import * as CpuCalibration from "./cpu-calibration.ts"
import { it } from "./effect-test.ts"

const ingestCeiling = 3.56

const decodeCeiling = 2.3

const rounds = 4

const leaves = 1000

const warmups = 2

const warmLeaves = 200

const nodes = 10_011

const client = ClientId.make(1)

const base = 1_790_000_000_000_000_000

const at = (offset: number) => `${base + offset * 1000}`

const rootJson = TracerFixtures.spanJson({
  spanId: "large.root",
  traceId: "large",
  name: "large.root",
  status: TracerFixtures.startedAt(at(0)),
})

const childJson = (index: number, status: string) =>
  TracerFixtures.spanJson({
    spanId: `child-${index}`,
    traceId: "large",
    name: "large.child",
    status,
    parent: TracerFixtures.someParent(rootJson),
    attributes: `[["child.index",${index}]]`,
  })

const leafJson = (index: number, leaf: number, status: string) =>
  TracerFixtures.spanJson({
    spanId: `leaf-${index}-${leaf}`,
    traceId: "large",
    name: "large.leaf",
    status,
    parent: TracerFixtures.someParent(childJson(index, TracerFixtures.startedAt(at(index)))),
    attributes: `[["leaf.index",${leaf}]]`,
  })

const largeTraceLines = (count: number): ReadonlyArray<string> => [
  rootJson,
  ...Array.flatMap(Array.range(1, 10), (index) => {
    const offset = index * 10_000

    return [
      childJson(index, TracerFixtures.startedAt(at(offset))),
      ...Array.flatMap(Array.range(1, count), (leaf) => [
        leafJson(index, leaf, TracerFixtures.startedAt(at(offset + leaf))),
        leafJson(index, leaf, TracerFixtures.succeededBetween(at(offset + leaf), at(offset + leaf + 1))),
      ]),
      childJson(index, TracerFixtures.succeededBetween(at(offset), at(offset + count + 2))),
    ]
  }),
]

const decodeRequest = Schema.decodeUnknownExit(Schema.fromJsonString(Schema.toCodecJson(DevToolsSchema.Request)))

const ingestLine = (tree: SpanTree.SpanTree, line: string) => {
  const request = CpuCalibration.codecValue(decodeRequest(line))

  return Match.valueTags(request, {
    Ping: () => tree,
    MetricsSnapshot: () => tree,
    Span: (span) => SpanTree.ingest(tree, span, client),
    SpanEvent: (event) => SpanTree.ingest(tree, event, client),
  })
}

const Sync = Data.taggedEnum<SpanTreeSync>()

const served = (tree: SpanTree.SpanTree) => encodedSpanTreeSync(Sync.Full({ version: SpanTreeVersion.make(1), tree }))

const decodeSync = Schema.decodeUnknownExit(Schema.fromJsonString(Schema.toCodecJson(SpanTreeSync)))

const received = (body: string) => SpanTree.restoreParents(CpuCalibration.codecValue(decodeSync(body)).tree)

type Workload = {
  readonly lines: ReadonlyArray<string>
  readonly stream: ReadonlyArray<string>
  readonly body: string
}

const workload = (count: number): Workload => ({
  lines: largeTraceLines(count),
  stream: CpuCalibration.calibrationLines(count),
  body: CpuCalibration.calibrationBody(count),
})

const threadMillis = () => {
  const { system, user } = process.threadCpuUsage()

  return (user + system) / 1000
}

const measured = <A>(work: () => A) =>
  Effect.sync(() => {
    Bun.gc(true)

    const before = threadMillis()
    const value = work()

    return [value, threadMillis() - before] as const
  })

const round = Effect.fnUntraced(function* (load: Workload) {
  const { lines, stream, body: reference } = load

  const [, calibration] = yield* measured(() => CpuCalibration.calibrate(stream))
  const [records, bulkDecode] = yield* measured(() => CpuCalibration.decodeBulk(reference))
  // The encode baseline is JSON.stringify itself, so tsconfig.json turns globalJson off for this file.
  const [, bulkEncode] = yield* measured(() => JSON.stringify(CpuCalibration.encodeBulk(records)))
  const [tree, ingest] = yield* measured(() => Array.reduce(lines, SpanTree.empty, ingestLine))
  const [body, encode] = yield* measured(() => served(tree))
  const [decodedTree, decode] = yield* measured(() => received(body))

  return {
    nodes: HashMap.size(tree.nodes),
    decodedNodes: HashMap.size(decodedTree.nodes),
    ingest: ingest / calibration,
    decode: decode / bulkDecode,
    encode: encode / bulkEncode,
    total: (ingest + encode + decode) / (calibration + bulkDecode + bulkEncode),
  }
})

const median = (values: Array.NonEmptyReadonlyArray<number>) => {
  const sorted = Array.sort(values, Order.Number)

  const middle = Function.pipe(
    sorted,
    Array.drop(Math.ceil(sorted.length / 2) - 1),
    Array.take(sorted.length % 2 === 0 ? 2 : 1),
  )

  return Number.sumAll(middle) / middle.length
}

const rounded = (value: number) => Number.round(value, 3)

const shown = (ratios: ReadonlyArray<number>) =>
  Function.pipe(
    ratios,
    Array.map((ratio) => `${rounded(ratio)}`),
    Array.join(", "),
  )

describe("cpu guard", () => {
  it.live(
    "the session's span ingest and the client's span-tree decode stay within their calibrated CPU ratios",
    () =>
      Effect.gen(function* () {
        const warm = workload(warmLeaves)
        const full = workload(leaves)

        yield* Effect.forEach(Array.range(1, warmups), () => round(warm), { concurrency: 1, discard: true })

        const samples = yield* Effect.forEach(
          Array.makeBy(rounds, () => full),
          round,
          { concurrency: 1 },
        )

        const ingestRounds = Array.map(samples, (sample) => sample.ingest)
        const decodeRounds = Array.map(samples, (sample) => sample.decode)
        const ingest = median(ingestRounds)
        const decode = median(decodeRounds)

        yield* Console.log(
          jsonLiteral({
            signal: "cpu-guard",
            cpu: Option.match(Array.head(cpus()), { onNone: () => "unknown", onSome: (cpu) => cpu.model }),
            ingest: rounded(ingest),
            ingestCeiling,
            ingestRounds: Array.map(ingestRounds, rounded),
            decode: rounded(decode),
            decodeCeiling,
            decodeRounds: Array.map(decodeRounds, rounded),
            encode: rounded(median(Array.map(samples, (sample) => sample.encode))),
            total: rounded(median(Array.map(samples, (sample) => sample.total))),
          }),
        ).pipe(Effect.provideService(Console.Console, globalThis.console))

        for (const sample of samples) {
          expect(sample.nodes, "the session's tree holds the whole trace").toBe(nodes)
          expect(sample.decodedNodes, "the client's decoded tree holds the whole trace").toBe(nodes)
        }

        expect(
          ingest,
          `ingest CPU ratio ${rounded(ingest)} is over its ceiling ${ingestCeiling} (rounds ${shown(ingestRounds)})`,
        ).toBeLessThanOrEqual(ingestCeiling)
        expect(
          decode,
          `client decode CPU ratio ${rounded(decode)} is over its ceiling ${decodeCeiling} (rounds ${shown(decodeRounds)})`,
        ).toBeLessThanOrEqual(decodeCeiling)
      }),
    60_000,
  )
})
