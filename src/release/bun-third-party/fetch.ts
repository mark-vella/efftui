import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as Hash from "effect/crypto/Digest"
import * as Hex from "effect/encoding/Hex"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { CommandFailed } from "@efftui/release/error.ts"
import { runForStdout } from "@efftui/release/process.ts"

import { ChecksumMismatch, DownloadFailed } from "./error.ts"
import { Commit } from "./schema.ts"

export type Digest = { readonly algorithm: "SHA-256" | "SHA-512"; readonly hex: string }

const algorithms = { "SHA-256": Hash.sha256, "SHA-512": Hash.sha512 } as const

export type FileBytes = { readonly path: string; readonly bytes: Uint8Array }

export type TreeEntry = { readonly type: string; readonly name: string; readonly object: string }

const git = (directory: string, args: Array.NonEmptyReadonlyArray<string>) =>
  runForStdout(
    ChildProcess.make("git", ["--git-dir", `${directory}/.git`, "--work-tree", directory, ...args], {
      forceKillAfter: "5 seconds",
    }),
    `git ${args[0]}`,
  )

const bare = (repository: string, args: Array.NonEmptyReadonlyArray<string>) =>
  runForStdout(
    ChildProcess.make("git", ["--git-dir", repository, ...args], { forceKillAfter: "5 seconds" }),
    `git ${args[0]}`,
  )

const isCommit = Schema.is(Commit)

const slug = (url: string) => url.replace(/^https?:\/\//, "").replaceAll(/[^A-Za-z0-9.-]+/g, "_")

const repositoryOf = (cache: string, url: string) => Effect.map(Path.Path, (path) => path.join(cache, "git", slug(url)))

const isCacheOf = Effect.fnUntraced(
  function* (repository: string, url: string) {
    const [isBare, origin] = yield* Effect.all(
      [
        bare(repository, ["rev-parse", "--is-bare-repository"]),
        bare(repository, ["config", "--get", "remote.origin.url"]),
      ],
      { concurrency: 1 },
    )

    return String.trim(isBare) === "true" && String.trim(origin) === url
  },
  Effect.catchTags({ "Release.CommandFailed": () => Effect.succeed(false) }),
)

const createCache = Effect.fnUntraced(function* (repository: string, url: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const parent = path.dirname(repository)

  yield* fs.remove(repository, { recursive: true, force: true })
  yield* fs.makeDirectory(parent, { recursive: true })

  const workspace = yield* fs.makeTempDirectoryScoped({ directory: parent, prefix: ".creating-" })
  const staging = path.join(workspace, "git")

  yield* bare(staging, ["init", "-q", "--bare"])
  yield* bare(staging, ["remote", "add", "origin", url])
  yield* fs.rename(staging, repository).pipe(
    Effect.catchTags({
      PlatformError: (error) =>
        Effect.flatMap(isCacheOf(repository, url), (ready) => (ready ? Effect.void : Effect.fail(error))),
    }),
  )
}, Effect.scoped)

/**
 * Fetches `ref` (a commit, an annotated tag object or a ref name) of `url` into a cached bare repository without its
 * trees and blobs, and returns the commit it names. Git fetches each object it later reads and verifies it against its
 * hash, so reads stay pinned to the commit.
 */
export const fetchCommit = Effect.fn("BunThirdParty.fetchCommit")(function* (
  cache: string,
  input: {
    readonly url: string
    readonly ref: string
  },
) {
  const { url, ref } = input

  const repository = yield* repositoryOf(cache, url)
  const pinned = isCommit(ref)

  yield* Effect.annotateCurrentSpan({ url, ref })

  if (!(yield* isCacheOf(repository, url))) {
    yield* createCache(repository, url)
  }

  const peel = (object: string) =>
    bare(repository, ["rev-parse", "--verify", "-q", `${object}^{commit}`]).pipe(Effect.map(String.trim))

  const present = yield* pinned ? peel(ref).pipe(Effect.option, Effect.map(Option.getOrUndefined)) : Effect.undefined

  if (present !== undefined) {
    return present
  }

  yield* bare(repository, ["fetch", "-q", "--depth", "1", "--filter=tree:0", "origin", ref])

  yield* bare(repository, ["rev-parse", "FETCH_HEAD"]).pipe(
    Effect.map(String.trim),
    Effect.filterOrFail(
      (fetched) => !pinned || fetched === ref,
      (fetched) => ChecksumMismatch.make({ source: `${url}@${ref}`, expected: ref, actual: fetched }),
    ),
  )

  return yield* peel("FETCH_HEAD")
})

/** The entries of `directory` (the repository root when empty) at `commit` of a repository fetched with `fetchCommit`. */
export const listTree = Effect.fn("BunThirdParty.listTree")(function* (
  cache: string,
  input: {
    readonly url: string
    readonly commit: string
    readonly directory: string
  },
) {
  const { url, commit, directory } = input

  const repository = yield* repositoryOf(cache, url)
  const listing = yield* bare(repository, ["ls-tree", directory === "" ? commit : `${commit}:${directory}`])

  return Function.pipe(
    String.trimEnd(listing),
    String.split("\n"),
    Array.filterMap((line) => {
      const [meta, name = ""] = String.split(line, "\t")
      const [, type = "", object = ""] = String.split(meta, " ")

      return name === "" ? Result.failVoid : Result.succeed<TreeEntry>({ type, name, object })
    }),
  )
})

const catFileFailed = (cause: PlatformError.PlatformError) =>
  CommandFailed.make({ command: "git cat-file", detail: cause.message, cause })

const blob = Effect.fnUntraced(function* (repository: string, object: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const handle = yield* spawner
    .spawn(
      ChildProcess.make("git", ["--git-dir", repository, "cat-file", "blob", object], { forceKillAfter: "5 seconds" }),
    )
    .pipe(Effect.mapError(catFileFailed))

  const [bytes, stderr, exitCode] = yield* Effect.all(
    [Stream.mkUint8Array(handle.stdout), handle.stderr.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
    { concurrency: "unbounded" },
  ).pipe(Effect.mapError(catFileFailed))

  if (exitCode !== 0) {
    return yield* CommandFailed.make({ command: "git cat-file", detail: `${object}: ${String.trim(stderr)}` })
  }

  return bytes
}, Effect.scoped)

/** The bytes of `paths` at `commit` of a repository fetched with `fetchCommit`. */
export const readTree = Effect.fn("BunThirdParty.readTree")(function* (
  cache: string,
  input: {
    readonly url: string
    readonly commit: string
    readonly paths: ReadonlyArray<string>
  },
) {
  const { url, commit, paths } = input

  const repository = yield* repositoryOf(cache, url)

  return yield* Effect.forEach(
    paths,
    (file) => Effect.map(blob(repository, `${commit}:${file}`), (bytes): FileBytes => ({ path: file, bytes })),
    { concurrency: 1 },
  )
})

/**
 * A checkout of `commit` of `url` under `cache`, reused when it is already at that commit and no tracked file differs
 * from it. With `sparse` directories it holds only those directories (and the files at the root of each parent),
 * fetching just their blobs.
 */
export const checkout = Effect.fn("BunThirdParty.checkout")(function* (
  cache: string,
  input: {
    readonly url: string
    readonly commit: string
    readonly sparse?: ReadonlyArray<string> | undefined
  },
) {
  const { url, commit, sparse = [] } = input

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const partial = Array.isReadonlyArrayNonEmpty(sparse)
  const directory = path.join(cache, partial ? "sparse" : "checkouts", slug(url))

  yield* Effect.annotateCurrentSpan({ url, commit })

  const head = yield* git(directory, ["rev-parse", "HEAD"]).pipe(
    Effect.map(String.trim),
    Effect.catchTags({ "Release.CommandFailed": () => Effect.succeed("") }),
  )

  const unchanged = git(directory, ["status", "--porcelain", "--untracked-files=no"]).pipe(Effect.map(String.isEmpty))
  const clean = yield* head === commit ? unchanged : Effect.succeed(false)

  if (clean) {
    if (partial) {
      yield* git(directory, ["sparse-checkout", "set", "--cone", ...sparse])
    }

    return directory
  }

  yield* fs.remove(directory, { recursive: true, force: true })
  yield* fs.makeDirectory(directory, { recursive: true })
  yield* git(directory, ["init", "-q"])
  yield* git(directory, ["remote", "add", "origin", url])

  if (partial) {
    yield* git(directory, ["sparse-checkout", "set", "--cone", ...sparse])
  }

  yield* git(directory, ["fetch", "-q", "--depth", "1", ...(partial ? ["--filter=blob:none"] : []), "origin", commit])
  yield* git(directory, ["checkout", "-q", "--detach", commit])

  yield* git(directory, ["rev-parse", "HEAD"]).pipe(
    Effect.map(String.trim),
    Effect.filterOrFail(
      (checkedOut) => checkedOut === commit,
      (checkedOut) => ChecksumMismatch.make({ source: url, expected: commit, actual: checkedOut }),
    ),
  )

  return directory
})

/** Downloads `url` into `file` once, failing unless its bytes match `digest`. */
export const download = Effect.fn("BunThirdParty.download")(function* (
  url: string,
  input: {
    readonly file: string
    readonly digest: Digest
  },
) {
  const { file, digest } = input

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const crypto = yield* Hash.Digest
  const client = yield* HttpClient.HttpClient

  yield* Effect.annotateCurrentSpan({ url })

  const check = (bytes: Uint8Array) =>
    crypto.digest(algorithms[digest.algorithm], bytes).pipe(
      Effect.map(Hex.encode),
      Effect.filterOrFail(
        (actual) => actual === digest.hex,
        (actual) => ChecksumMismatch.make({ source: url, expected: digest.hex, actual }),
      ),
    )

  if (yield* fs.exists(file)) {
    const cached = yield* fs.readFile(file)

    yield* check(cached)

    return file
  }

  const bytes = yield* client.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.arrayBuffer),
    Effect.mapBoth({
      onSuccess: (buffer) => new Uint8Array(buffer),
      onFailure: (cause) => DownloadFailed.make({ source: url, cause }),
    }),
  )

  yield* check(bytes)
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  yield* fs.writeFile(`${file}.part`, bytes)
  yield* fs.rename(`${file}.part`, file)

  return file
})

/** Extracts `members` of the gzipped tarball `archive` (all of it when empty) into a fresh directory. */
export const extract = Effect.fnUntraced(function* (archive: string, members: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped()

  yield* runForStdout(
    ChildProcess.make("tar", ["-xzf", archive, "-C", directory, ...members], { forceKillAfter: "5 seconds" }),
    "tar",
  )

  return directory
})
