import * as Array from "effect/Array"
import * as Brand from "effect/Brand"
import * as Data from "effect/Data"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Reducer from "effect/Reducer"

export type Bucket = number

const bucketsPerDecade = 40

const decades = 12

export const lastBucket: Bucket = bucketsPerDecade * decades

export const bucketOf = (nanos: number): Bucket =>
  nanos <= 1 ? 0 : Number.clamp(Math.ceil(bucketsPerDecade * Math.log10(nanos)), { minimum: 0, maximum: lastBucket })

export const upperBound = (bucket: Bucket): number =>
  bucket < lastBucket ? 10 ** (bucket / bucketsPerDecade) : Infinity

type BucketCount = { readonly bucket: Bucket; readonly count: number }

export type Histogram = Brand.Branded<ReadonlyArray<BucketCount>, "Histogram">

const Histogram = Brand.nominal<Histogram>()

export const single = (bucket: Bucket): Histogram => Histogram([{ bucket, count: 1 }])

const byBucket = Order.mapInput(Number.Order, ({ bucket }: BucketCount) => bucket)

export const histogramOf = (counts: ReadonlyMap<Bucket, number>): Histogram =>
  Histogram(
    Array.sort(
      Array.map(Array.fromIterable(counts), ([bucket, count]) => ({ bucket, count })),
      byBucket,
    ),
  )

const sumAll = (histograms: Iterable<Histogram>) => {
  const counts = new Map<Bucket, number>()

  for (const histogram of histograms) {
    for (const { bucket, count } of histogram) {
      counts.set(bucket, (counts.get(bucket) ?? 0) + count)
    }
  }

  return histogramOf(counts)
}

export const ReducerSum: Reducer.Reducer<Histogram> = Reducer.make(
  (self, that) => sumAll([self, that]),
  Histogram([]),
  sumAll,
)

export type QuantileEstimate = Data.TaggedEnum<{
  AtMost: { readonly nanos: number }
  Longest: { readonly nanos: number }
  Above: { readonly nanos: number }
}>

export const QuantileEstimate = Data.taggedEnum<QuantileEstimate>()

export const boundRatio = 10 ** (1 / bucketsPerDecade)

/** The nearest-rank `fraction` quantile of `histogram`, whose longest duration is `max`. */
export const quantile = ({
  histogram,
  fraction,
  max,
}: {
  readonly histogram: Histogram
  readonly fraction: number
  readonly max: number
}): Option.Option<QuantileEstimate> => {
  const total = Number.sumAll(Array.map(histogram, ({ count }) => count))
  const rank = Number.max(Math.ceil(fraction * total), 1)

  return Array.findFirst(
    Array.zip(histogram, Array.scan(histogram, 0, (seen, { count }) => seen + count).slice(1)),
    ([, seen]) => seen >= rank,
  ).pipe(
    Option.map(([{ bucket }]) => {
      if (rank === total) {
        return QuantileEstimate.Longest({ nanos: max })
      }

      return bucket === lastBucket
        ? QuantileEstimate.Above({ nanos: upperBound(lastBucket - 1) })
        : QuantileEstimate.AtMost({ nanos: Number.min(upperBound(bucket), max) })
    }),
  )
}

export const fewestBelowLongest = (fraction: number) => Math.round(1 / (1 - fraction))

export const estimateNanos = QuantileEstimate.$match({
  AtMost: ({ nanos }) => nanos,
  Longest: ({ nanos }) => nanos,
  Above: ({ nanos }) => nanos,
})
