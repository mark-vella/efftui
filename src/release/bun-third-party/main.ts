import * as Array from "effect/Array"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as Argument from "effect/cli/Argument"
import * as Command from "effect/cli/Command"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

import { BunCrypto, BunRuntime, BunServices } from "@effect/platform-bun"

import packageJson from "#package.json" with { type: "json" }

import { copyleftPattern } from "./copyleft.ts"
import { inventory } from "./inventory.ts"
import { CopyleftScanJson, ThirdPartyJson } from "./schema.ts"

const command = Command.make(
  "bun-third-party",
  {
    cache: Argument.String("cache").pipe(
      Argument.withDescription("A directory for fetched sources and downloads, reused across runs"),
    ),
  },
  Effect.fn(function* (input) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const licenses = path.resolve("licenses", "bun")
    const result = yield* inventory(path.resolve(input.cache), licenses)

    const index = yield* Function.pipe(
      { bun: result.bun, components: result.components },
      Schema.encodeEffect(ThirdPartyJson),
    )

    const scan = yield* Function.pipe(
      {
        bun: result.bun,
        pattern: copyleftPattern,
        identifiers: result.identifiers,
        trees: result.scan,
      },
      Schema.encodeEffect(CopyleftScanJson),
    )

    yield* fs.remove(path.join(licenses, "third-party"), { recursive: true, force: true })

    yield* Effect.forEach(
      result.files,
      (file) =>
        fs
          .makeDirectory(path.dirname(path.join(licenses, file.path)), { recursive: true })
          .pipe(Effect.andThen(fs.writeFile(path.join(licenses, file.path), file.bytes))),
      { concurrency: 1 },
    )

    yield* fs.writeFileString(path.join(licenses, "third-party.json"), `${index}\n`)
    yield* fs.writeFileString(path.join(licenses, "copyleft-scan.json"), `${scan}\n`)

    const bytes = Array.reduce(result.files, 0, (total, file) => total + file.bytes.length)
    const hits = Array.reduce(result.scan, 0, (total, scanned) => total + scanned.hits.length)

    yield* Console.log(
      `${result.components.length} components, ${result.files.length} files (${bytes} bytes) in licenses/bun/third-party`,
    )
    yield* Console.log(`${result.scan.length} source trees scanned, ${hits} copyleft matches classified`)
  }),
)

command.pipe(
  Command.run({ version: packageJson.version }),
  Effect.provide([BunServices.layer, BunCrypto.layer, FetchHttpClient.layer]),
  BunRuntime.runMain,
)
