import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Record from "effect/Record"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import * as ReleaseError from "@efftui/release/error.ts"
import type { Target } from "@efftui/release/targets.ts"

/** Where a license text lives: in the owning package as installed, or committed under the notices texts directory. */
export type Text = Data.TaggedEnum<{
  Installed: { readonly file: string }
  Committed: { readonly file: string }
}>

export const Text = Data.taggedEnum<Text>()

type Notice = {
  readonly name: string
  readonly license: string
  readonly copyright: ReadonlyArray<string>
  readonly source: string
  readonly texts: Array.NonEmptyReadonlyArray<Text>
}

/** Third-party code inlined into a shipped package's bundles, or embedded beside them as a file asset. */
export type Component = Notice & {
  readonly version: Option.Option<string>
  /** Files of the owning package that embed this component. */
  readonly assets: ReadonlyArray<string>
  /** Package names that module-path comments in the owning package's bundles use for this component. */
  readonly inlines: ReadonlyArray<string>
}

/** An npm package whose files the release binary embeds. */
export type Package = Notice & {
  readonly version: string
  /** The targets whose binary embeds it; none means every target. */
  readonly targets: Option.Option<Array.NonEmptyReadonlyArray<Target["id"]>>
  /** Files of the package embedded as file assets that none of its components claim. */
  readonly assets: ReadonlyArray<string>
  /** Shipped files whose in-file copyright or license notices this entry and its components cover. */
  readonly accounts: ReadonlyArray<string>
  readonly components: ReadonlyArray<Component>
}

/** Third-party material adapted into efftui's own shipped source files. */
export type Adaptation = Omit<Notice, "texts"> & {
  readonly version: string
  /** Committed license texts, relative to the notices texts directory. */
  readonly texts: Array.NonEmptyReadonlyArray<string>
  /** efftui source files, relative to the compile root, that carry the adapted material. */
  readonly files: Array.NonEmptyReadonlyArray<string>
}

const MetafileInput = Schema.Struct({ format: Schema.String.pipe(Schema.optional) })

const Metafile = Schema.fromJsonString(Schema.Struct({ inputs: Schema.Record(Schema.String, MetafileInput) }))

const decodeMetafile = Schema.decodeEffect(Metafile)

const InstalledManifest = Schema.fromJsonString(Schema.Struct({ version: Schema.String }))

const decodeInstalledManifest = Schema.decodeEffect(InstalledManifest)

const nodeModules = "node_modules/"

const noticeMarker =
  /\bcopyright\b|@license\b|SPDX-License-Identifier|\blicen[cs]ed under\b|\bunder (?:the )?[\w.-]+ licen[cs]e\b|\blicen[cs]e applies\b/i

const modulePathMarker = /^[;\s]*\/\/ (?:CONCATENATED MODULE: |EXTERNAL MODULE: )?(\S*node_modules\/\S+)/gm

const bunStoreEntry = /\.bun\/([^/]+)\/node_modules\//

const bundledModule = /\.[cm]?js$/

export const readMetafile = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file)

  const metafile = yield* decodeMetafile(text).pipe(
    Effect.mapError((cause) =>
      ReleaseError.CommandFailed.make({
        command: "bun build",
        detail: `unreadable metafile ${file}: ${cause.message}`,
        cause,
      }),
    ),
  )

  return metafile.inputs
})

export const thirdPartyInputs = (inputs: Record.ReadonlyRecord<string, unknown>) => {
  const thirdParty = Function.pipe(
    inputs,
    Record.keys,
    Array.filter((input) => input.includes(nodeModules)),
  )

  return Array.sort(thirdParty, Order.String)
}

const packageOf = (input: string) => {
  const start = input.lastIndexOf(nodeModules) + nodeModules.length
  const segments = String.split(input.slice(start), "/")
  const depth = segments[0].startsWith("@") ? 2 : 1
  const name = Function.pipe(segments, Array.take(depth), Array.join("/"))

  return {
    root: `${input.slice(0, start)}${name}`,
    name,
    file: Function.pipe(segments, Array.drop(depth), Array.join("/")),
  }
}

const markerOf = (modulePath: string) => {
  const { name } = packageOf(modulePath)

  const maybeVersion = Option.fromNullishOr(bunStoreEntry.exec(modulePath)?.[1]).pipe(
    Option.map((entry) => entry.slice(entry.lastIndexOf("@") + 1).split("+")[0] ?? entry),
  )

  return {
    name,
    version: maybeVersion,
    label: Option.match(maybeVersion, { onNone: () => name, onSome: (at) => `${name}@${at}` }),
  }
}

const appliesTo = (target: Target) => (entry: Package) =>
  Option.match(entry.targets, { onNone: () => true, onSome: (ids) => Array.contains(ids, target.id) })

type Shipped = {
  readonly root: string
  readonly name: string
  readonly files: ReadonlyArray<string>
  readonly assets: ReadonlyArray<string>
}

type Listing = {
  readonly owner: Shipped
  readonly notice: Notice & { readonly version: Option.Option<string>; readonly assets: ReadonlyArray<string> }
  readonly embeddedIn: Option.Option<string>
}

type Rendered = Omit<Notice, "texts"> & {
  readonly version: Option.Option<string>
  readonly texts: ReadonlyArray<string>
  readonly placement: ReadonlyArray<string>
}

const rule = "=".repeat(80)

const byNameThenVersion = Order.combine(
  Order.mapInput(Order.String, (entry: Rendered) => entry.name),
  Order.mapInput(Order.String, (entry: Rendered) => Option.getOrElse(entry.version, () => "")),
)

const renderEntry = (entry: Rendered) =>
  Array.join(
    [
      rule,
      `${entry.name} ${Option.getOrElse(entry.version, () => "(version unknown)")}`,
      `License: ${entry.license}`,
      `Source: ${entry.source}`,
      ...entry.copyright,
      ...entry.placement,
      "",
      Function.pipe(
        entry.texts,
        Array.map((text) => (text.endsWith("\n") ? text : `${text}\n`)),
        Array.join("\n"),
      ),
    ],
    "\n",
  )

const headerFor = (target: Target) =>
  Function.pipe(
    `
|THIRD-PARTY NOTICES for efftui (${target.id})
|
|The efftui binary for ${target.id} embeds the third-party software listed below. Each entry gives
|its version, license, source and copyright notices, followed by the full license text it is
|distributed under.
`,
    String.stripMargin,
    String.trimStart,
  )

const render = (target: Target, entries: ReadonlyArray<Rendered>) => {
  const sorted = Array.sort(entries, byNameThenVersion)

  return Array.join([headerFor(target), ...Array.map(sorted, renderEntry)], "\n")
}

/**
 * Checks the third-party inputs of a release compile against `inventory`, and efftui's own inputs against
 * `adaptations`, and renders the target's `THIRD-PARTY-NOTICES.txt`. `root` is the directory the compile ran in,
 * which the metafile's paths are relative to. Fails with every disagreement between the shipped graph and the
 * inventory at once.
 */
export const notices = Effect.fn("Release.notices")(function* (input: {
  readonly root: string
  readonly metafile: string
  readonly target: Target
  readonly inventory: ReadonlyArray<Package>
  readonly adaptations: ReadonlyArray<Adaptation>
  readonly texts: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const inputs = yield* readMetafile(input.metafile)
  const applicable = Array.filter(input.inventory, appliesTo(input.target))

  const shipped: ReadonlyArray<Shipped> = Function.pipe(
    thirdPartyInputs(inputs),
    Array.groupBy((file) => packageOf(file).root),
    Record.toEntries,
    Array.map(([root, members]) => ({
      root: path.resolve(input.root, root),
      name: packageOf(members[0]).name,
      files: Array.map(members, (member) => packageOf(member).file),
      assets: Array.filterMap(members, (member) =>
        inputs[member]?.format === undefined ? Result.succeed(packageOf(member).file) : Result.failVoid,
      ),
    })),
  )

  const scan = Effect.fnUntraced(function* (
    pkg: Shipped,
    recorded: { readonly entry: Package; readonly file: string },
  ) {
    const { entry, file } = recorded

    const source = yield* fs.readFileString(path.join(pkg.root, file))

    const markers = Function.pipe(
      source.matchAll(modulePathMarker),
      Array.fromIterable,
      Array.map((match) => markerOf(match[1] ?? "")),
      Array.dedupeWith((left, right) => left.label === right.label),
    )

    const unrecorded = Array.filter(
      markers,
      (marker) =>
        !Array.some(
          entry.components,
          (component) =>
            Array.contains(component.inlines, marker.name) &&
            Option.match(marker.version, {
              onNone: () => true,
              onSome: (version) => Option.contains(component.version, version),
            }),
        ),
    )

    return [
      ...Array.map(unrecorded, (marker) =>
        ReleaseError.NoticeProblem.cases.UnrecordedInline.make({ packageName: pkg.name, file, inlined: marker.label }),
      ),
      ...(noticeMarker.test(source) && !Array.contains(entry.accounts, file)
        ? [ReleaseError.NoticeProblem.cases.UnaccountedNotice.make({ packageName: pkg.name, file })]
        : []),
    ]
  })

  const check = Effect.fnUntraced(function* (pkg: Shipped) {
    const manifest = path.join(pkg.root, "package.json")

    const installed = yield* fs.readFileString(manifest).pipe(
      Effect.flatMap(
        Function.flow(
          decodeInstalledManifest,
          Effect.mapError((error) => ReleaseError.InvalidPackageJson.make({ file: manifest, issue: error.message })),
        ),
      ),
    )

    const entry = Array.findFirst(applicable, (candidate) => candidate.name === pkg.name).pipe(Option.getOrUndefined)

    if (entry === undefined) {
      return {
        problems: [
          ReleaseError.NoticeProblem.cases.Unlisted.make({ packageName: pkg.name, version: installed.version }),
        ],
        listings: [],
      }
    }

    if (entry.version !== installed.version) {
      const mismatch = ReleaseError.NoticeProblem.cases.VersionMismatch.make({
        packageName: pkg.name,
        installed: installed.version,
        recorded: entry.version,
      })

      return { problems: [mismatch], listings: [] }
    }

    const claimed = [...entry.assets, ...Array.flatMap(entry.components, (component) => component.assets)]

    const scanned = yield* Effect.forEach(
      Array.filter(pkg.files, (file) => bundledModule.test(file)),
      (file) => scan(pkg, { entry, file }),
      { concurrency: 1 },
    )

    const problems: ReadonlyArray<ReleaseError.NoticeProblem> = [
      ...Function.pipe(
        pkg.assets,
        Array.filter((file) => !Array.contains(claimed, file)),
        Array.map((file) => ReleaseError.NoticeProblem.cases.UnclaimedAsset.make({ packageName: pkg.name, file })),
      ),
      ...Function.pipe(
        [...claimed, ...entry.accounts],
        Array.filter((file) => !Array.contains(pkg.files, file)),
        Array.map((file) => ReleaseError.NoticeProblem.cases.ClaimNotShipped.make({ entryName: pkg.name, file })),
      ),
      ...Array.flatten(scanned),
    ]

    const listings: ReadonlyArray<Listing> = [
      { owner: pkg, notice: { ...entry, version: Option.some(entry.version) }, embeddedIn: Option.none() },
      ...Array.map(entry.components, (component) => ({
        owner: pkg,
        notice: component,
        embeddedIn: Option.some(pkg.name),
      })),
    ]

    return { problems, listings }
  })

  const textAt = (text: { readonly name: string; readonly file: string; readonly location: string }) =>
    fs.readFileString(text.location).pipe(
      Effect.map(Result.succeed),
      Effect.catchReason("PlatformError", "NotFound", () =>
        Effect.succeed(
          Result.fail(ReleaseError.NoticeProblem.cases.MissingText.make({ entryName: text.name, file: text.file })),
        ),
      ),
    )

  const textOf = (owner: Shipped, text: Text) =>
    textAt({
      name: owner.name,
      file: text.file,
      location: Text.$match(text, {
        Installed: (installed) => path.join(owner.root, installed.file),
        Committed: (committed) => path.join(input.texts, committed.file),
      }),
    })

  const checked = yield* Effect.forEach(shipped, check, { concurrency: 1 })
  const listings = Array.flatMap(checked, (result) => result.listings)

  const groups = Function.pipe(
    listings,
    Array.groupBy((listing) => `${listing.notice.name}@${Option.getOrElse(listing.notice.version, () => "")}`),
    Record.values,
  )

  const rendered = yield* Effect.forEach(
    groups,
    (group) => {
      const first = Array.findFirst(group, (listing) => Option.isNone(listing.embeddedIn)).pipe(
        Option.getOrElse(() => group[0]),
      )

      return Effect.map(
        Effect.forEach(first.notice.texts, (text) => textOf(first.owner, text), { concurrency: 1 }),
        (texts) => {
          const owners = Function.pipe(
            group,
            Array.map((listing) => listing.embeddedIn),
            Array.getSomes,
            Array.dedupe,
          )

          const embeddedIn = Array.sort(owners, Order.String)

          const files = Array.flatMap(group, (listing) =>
            Array.map(listing.notice.assets, (asset) => `${listing.owner.name}/${asset}`),
          )

          const entry: Rendered = {
            ...first.notice,
            texts: Array.getSuccesses(texts),
            placement: [
              ...(Array.isReadonlyArrayNonEmpty(embeddedIn) ? [`Embedded in: ${Array.join(embeddedIn, ", ")}`] : []),
              ...(Array.isReadonlyArrayNonEmpty(files) ? [`Files: ${Array.join(files, ", ")}`] : []),
            ],
          }

          return { entry, missing: Array.getFailures(texts) }
        },
      )
    },
    { concurrency: 1 },
  )

  const own = Function.pipe(
    inputs,
    Record.keys,
    Array.filter((file) => !file.includes(nodeModules)),
  )

  const claimedOwn = Array.flatMap(input.adaptations, (adaptation) => adaptation.files)

  const unclaimedOwnNotices = yield* Effect.filter(
    Array.filter(own, (file) => !Array.contains(claimedOwn, file)),
    (file) => Effect.map(fs.readFileString(path.join(input.root, file)), (source) => noticeMarker.test(source)),
  )

  const adapted = yield* Effect.forEach(
    input.adaptations,
    (adaptation) =>
      Effect.map(
        Effect.forEach(
          adaptation.texts,
          (file) => textAt({ name: adaptation.name, file, location: path.join(input.texts, file) }),
          { concurrency: 1 },
        ),
        (texts) => {
          const entry: Rendered = {
            ...adaptation,
            version: Option.some(adaptation.version),
            texts: Array.getSuccesses(texts),
            placement: [`Adapted in efftui: ${Array.join(adaptation.files, ", ")}`],
          }

          return { entry, missing: Array.getFailures(texts) }
        },
      ),
    { concurrency: 1 },
  )

  const problems: ReadonlyArray<ReleaseError.NoticeProblem> = [
    ...Array.flatMap(checked, (result) => result.problems),
    ...Function.pipe(
      applicable,
      Array.filter((entry) => !Array.some(shipped, (pkg) => pkg.name === entry.name)),
      Array.map((entry) => ReleaseError.NoticeProblem.cases.NotShipped.make({ packageName: entry.name })),
    ),
    ...Array.flatMap(input.adaptations, (adaptation) =>
      Function.pipe(
        adaptation.files,
        Array.filter((file) => !Array.contains(own, file)),
        Array.map((file) =>
          ReleaseError.NoticeProblem.cases.ClaimNotShipped.make({ entryName: adaptation.name, file }),
        ),
      ),
    ),
    ...Array.map(unclaimedOwnNotices, (file) => ReleaseError.NoticeProblem.cases.UnclaimedOwnNotice.make({ file })),
    ...Array.flatMap([...rendered, ...adapted], (result) => result.missing),
  ]

  if (Array.isReadonlyArrayNonEmpty(problems)) {
    return yield* ReleaseError.NoticeInventoryMismatch.make({ target: input.target.id, problems })
  }

  return render(
    input.target,
    Array.map([...rendered, ...adapted], (result) => result.entry),
  )
})
