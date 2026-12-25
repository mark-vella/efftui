import * as Array from "effect/Array"
import * as Brand from "effect/Brand"
import * as Data from "effect/Data"
import * as Function from "effect/Function"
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

const byBucket = Order.mapInput(Number.Order, (bucketCount: BucketCount) => bucketCount.bucket)

export const histogramOf = (counts: ReadonlyMap<Bucket, number>): Histogram => {
  const bucketCounts = Function.pipe(
    counts,
    Array.fromIterable,
    Array.map(([bucket, count]) => ({ bucket, count })),
  )

  return Histogram(Array.sort(bucketCounts, byBucket))
}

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
export const quantile = (wanted: {
  readonly histogram: Histogram
  readonly fraction: number
  readonly max: number
}): Option.Option<QuantileEstimate> => {
  const total = Function.pipe(
    wanted.histogram,
    Array.map((bucket) => bucket.count),
    Number.sumAll,
  )

  const rank = Number.max(Math.ceil(wanted.fraction * total), 1)

  const runningTotals = Array.scan(wanted.histogram, 0, (seen, bucket) => seen + bucket.count)

  return Function.pipe(
    wanted.histogram,
    Array.zip(Array.drop(runningTotals, 1)),
    Array.findFirst(([, seen]) => seen >= rank),
    Option.map(([reached]) => {
      if (rank === total) {
        return QuantileEstimate.Longest({ nanos: wanted.max })
      }

      return reached.bucket === lastBucket
        ? QuantileEstimate.Above({ nanos: upperBound(lastBucket - 1) })
        : QuantileEstimate.AtMost({ nanos: Number.min(upperBound(reached.bucket), wanted.max) })
    }),
  )
}

export const fewestBelowLongest = (fraction: number) => Math.round(1 / (1 - fraction))

export const estimateNanos = QuantileEstimate.$match({
  AtMost: (atMost) => atMost.nanos,
  Longest: (longest) => longest.nanos,
  Above: (above) => above.nanos,
})
