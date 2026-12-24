# Third-party notices

Each release binary embeds third-party code: npm packages that `bun build --compile` bundles, file assets it embeds
beside them (native libraries, tree-sitter grammars and queries, a WebAssembly runtime), code those packages inline
in turn, and material adapted into efftui's own source files. Their licenses require their copyright and license
notices to travel with the binary. `release build` writes
them to `THIRD-PARTY-NOTICES.txt` for the target it builds, and refuses to stage a binary whose shipped graph the
inventory does not explain.

## What ships

Both the platform npm package (`@markvella/efftui-<target>`) and the GitHub archive (`efftui-<target>.tar.gz`) hold:

| Path                      | Contents                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `LICENSE`                 | efftui's own license                                                                     |
| `THIRD-PARTY-NOTICES.txt` | generated for that target at release build time                                          |
| `licenses/bun/...`        | the repository's `licenses/bun/` tree, copied verbatim, only when the repository has one |

The launcher package `@markvella/efftui` bundles only `node:` built-ins, so it carries no third-party notices. Staging
compiles it with a metafile and fails with `Release.LauncherNotSelfContained` if any input comes from `node_modules/`.

The Bun runtime inside the binary is not covered here. Its notices belong under `licenses/bun/`, which ships raw. `licenses/effectrc/` holds the licenses
of the lint and type-check setup, which is not in the binary, so it does not ship.

## How the check works

`release build` compiles with `--metafile=dist/release/<target>/metafile.json` (`src/release/compile.ts` builds the one
command both `release build` and the tests use). `src/release/notices/notices.ts` decodes that metafile, resolves each
`node_modules/` input to its package (the last `node_modules/` segment, scoped names included), reads the installed
`package.json` version, and compares the graph with `src/release/notices/inventory.ts`. A metafile input without a
`format` is an embedded file asset.

It fails with one `Release.NoticeInventoryMismatch` that lists every problem when:

1. a shipped package has no inventory entry for the target;
2. a shipped package's installed version differs from its entry;
3. an entry for the target does not ship, or an entry claims an asset or accounted file that does not ship;
4. an embedded file asset (including file-embedded JavaScript such as `@opentui/core/parser.worker.js`) is not claimed
   by its entry or one of the entry's components;
5. a module-path comment in a shipped bundle names a package that is not a recorded component of that entry, or names
   it at another version. Bun and esbuild write `// ../../node_modules/.bun/<pkg>@<version>/node_modules/<pkg>/...`;
   webpack writes `// CONCATENATED MODULE: ../../node_modules/<pkg>/...` and `// EXTERNAL MODULE: ...`;
6. a shipped bundle containing a copyright or license notice (`copyright`, `@license`, `SPDX-License-Identifier`,
   `licensed under`, `under the X license`, `license applies`) is not in its entry's `accounts`;
7. an entry in `adaptations` names an efftui file that is not a metafile input (a renamed or moved file fails here);
8. one of efftui's own inputs (any input outside `node_modules/`) contains such a notice and no entry in
   `adaptations` names it;

and when a license text an entry names does not exist. Otherwise it renders the notices: a header, then every shipped
package, every component it carries and every adaptation, sorted by name, each with its version, license, source,
copyright lines, the packages it is embedded in, the embedded files it owns (`Files:`) or the efftui files that adapt
it (`Adapted in efftui:`), and its verbatim license texts. A component that several packages carry (the native
libraries, when more than one native package ships) is listed once. The same inputs always produce the same bytes.

Staging writes the text into the platform package, copies `licenses/bun/` when it exists, packs, builds the archive, then
extracts the platform tarball and the archive and checks that each holds `THIRD-PARTY-NOTICES.txt` and every
`licenses/bun/` file byte for byte (`Release.StagedContentMismatch` otherwise; `npm pack` silently drops some names, such
as `*.orig` and `.gitignore`, so rename or remove such a file under `licenses/bun/`).

License texts an installed package provides (each package's `LICENSE`, the native packages' `LICENSE-*`, `PATENTS-*`
and `AUTHORS-*`) are read from `node_modules` at build time; the frozen, integrity-checked lockfile fixes their bytes.
Texts nothing installed provides are committed under `src/release/notices/texts/<component>/` as extensionless files.
Nothing is fetched from the network at build time.

## After a dependency bump

Run `bun run release build` (with `HOME` and the XDG variables pointed at a throwaway directory). If it fails, each line
names the package and file:

- a new or bumped package: add or update its entry (version, license, copyright, source, license files);
- a new embedded asset: add it to the entry's `assets`, or to the component whose code it is;
- a new inlined package or a new version of one: add or update the component, with `inlines` naming the package as the
  module-path comment does, and commit its license text at that exact version (the npm tarball's license file is the
  preferred source);
- a new in-file notice: read the file, record the code it credits as a component, and add the file to `accounts`;
- an `@opentui/core` bump: diff its `assets/markdown/highlights.scm` against Helix's
  `runtime/queries/markdown/highlights.scm` and update `texts/helix/SOURCE` (the version, URLs and the expressions it
  names), or drop the Helix component if no Helix expression is left. The real-graph test fails until SOURCE names the
  installed version and the Helix entry still holds `(info_string) @label` and the setext pattern.

Code adapted from another project into an efftui file that ships keeps that project's notice at the top of the file,
and gets an entry in `adaptations` naming the upstream, its pinned revision and the file, with the upstream license
committed under `texts/`. Moving or renaming the file means updating that entry. Check 8 finds only files that carry
the notice text itself; a file that credits its upstream in other words ("modeled on X") passes unclaimed, so add its
entry by hand.

Record where every new committed text came from in the table below. `bun test src/release/notices` checks the
real graph for the host against the inventory.

## Inventory

Measured on linux-x64 with Bun 1.4.2 and `bun install --frozen-lockfile` at the commit that introduced this file, and
checked again with Bun 1.5.0 by `bun test src/release/notices`. The darwin-arm64 and linux-arm64 entries are inferred
(see Unresolved).

### npm packages

| Package                                                    | Version       | License | Targets      | Notes                                                   |
| ---------------------------------------------------------- | ------------- | ------- | ------------ | ------------------------------------------------------- |
| effect, @effect/platform-bun, @effect/platform-node-shared | 4.2.2         | MIT     | all          | effect carries the ported code listed below             |
| @effect/atom-react                                         | 4.2.2         | MIT     | all          |                                                         |
| @opentui/core                                              | 0.9.19        | MIT     | all          | inlined packages, grammars, queries and fonts below     |
| @opentui/keymap, @opentui/react                            | 0.9.19        | MIT     | all          | bundles hold only OpenTUI's own sources                 |
| @opentui/core-linux-x64                                    | 0.9.19        | MIT     | linux-x64    | `libopentui.so`                                         |
| @opentui/core-linux-arm64                                  | 0.9.19        | MIT     | linux-arm64  | inferred; `libopentui.so`                               |
| @opentui/core-darwin-arm64                                 | 0.9.19        | MIT     | darwin-arm64 | inferred; `libopentui.dylib`                            |
| xstate                                                     | 6.0.0-beta.15 | MIT     | all          |                                                         |
| @xstate/effect                                             | 1.0.0-beta.7  | MIT     | all          |                                                         |
| react                                                      | 19.3.1        | MIT     | all          | production builds ship; their `@license React` headers  |
| react-reconciler                                           | 0.33.0        | MIT     | all          | as above                                                |
| scheduler                                                  | 0.27.0        | MIT     | all          | as above                                                |
| react-devtools-core                                        | 7.0.1         | MIT     | all          | ships no LICENSE file; components below                 |
| web-tree-sitter                                            | 0.25.10       | MIT     | all          | only `tree-sitter.wasm`, plus its JS inlined in OpenTUI |

The installed-but-unshipped packages (TypeScript, oxlint, oxfmt, @effect/tsgo, simple-git, @types/\*, bun-types, debug,
ms, ws, shell-quote, tinypool, csstype, undici-types, and the root copies of diff, string-width, strip-ansi,
ansi-regex, emoji-regex, get-east-asian-width and bun-ffi-structs) are not metafile inputs and are not listed.

Each native package is chosen by `@opentui/core`'s `resolveNativeLibraryPath`, which imports the package for the
running platform: `@opentui/core-<os>-<arch>`, or `@opentui/core-linux-<arch>-musl` when `OPENTUI_LIBC` is `musl`.
`compileCommand` defines `process.env.OPENTUI_LIBC` as the target's libc (`glibc` for both Linux targets), as
OpenCode's build does, so Bun drops the musl branch and embeds only the glibc package. Without the define Bun tries to
resolve the musl package, which it does not install on a glibc host, and the build fails. On the native release
runners the same rule gives `@opentui/core-darwin-arm64` on macos-15 and `@opentui/core-linux-arm64` on
ubuntu-24.04-arm.

### Adapted into efftui's own source

| Upstream | Version            | License | efftui file             | Text                                                                                                    |
| -------- | ------------------ | ------- | ----------------------- | ------------------------------------------------------------------------------------------------------- |
| OpenCode | 2.0.24 (`e7a34f0`) | MIT     | `src/keymap/keybind.ts` | `https://raw.githubusercontent.com/anomalyco/opencode/e7a34f09bfd9134dfade5a8ddb843f7030bc9a69/LICENSE` |

`src/keymap/keybind.ts` models its binding schema on OpenCode's `packages/tui/src/config/keybind.ts` at that commit
(`Copyright (c) 2025 opencode`). The committed text is byte-identical to the MIT notice at the top of
`src/keymap/keybind.ts`. The test helper `src/testing/effect-test.ts` is also adapted from OpenCode but does not ship,
so it has no entry.

### Components and where their texts came from

| Component                            | Version           | License                        | Carried by                                         | Text                                                                                                                                                                    |
| ------------------------------------ | ----------------- | ------------------------------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ansi-regex                           | 6.2.2             | MIT                            | @opentui/core (inlined)                            | npm `ansi-regex@6.2.2` tarball `license`                                                                                                                                |
| bun-ffi-structs                      | 0.3.1             | MIT                            | @opentui/core (inlined)                            | npm `bun-ffi-structs@0.3.1` `LICENSE`                                                                                                                                   |
| diff                                 | 9.0.0             | BSD-3-Clause                   | @opentui/core (inlined)                            | npm `diff@9.0.0` `LICENSE`                                                                                                                                              |
| emoji-regex                          | 10.6.0            | MIT                            | @opentui/core (inlined)                            | npm `emoji-regex@10.6.0` `LICENSE-MIT.txt`                                                                                                                              |
| get-east-asian-width                 | 1.4.0             | MIT                            | @opentui/core (inlined)                            | npm `get-east-asian-width@1.4.0` `license`                                                                                                                              |
| string-width                         | 7.2.0             | MIT                            | @opentui/core (inlined)                            | npm `string-width@7.2.0` `license`                                                                                                                                      |
| strip-ansi                           | 7.1.2             | MIT                            | @opentui/core (inlined)                            | npm `strip-ansi@7.1.2` `license`                                                                                                                                        |
| web-tree-sitter                      | 0.25.10           | MIT                            | @opentui/core (`parser.worker.js`)                 | npm `web-tree-sitter@0.25.10` `LICENSE` (the shipped package's own LICENSE is used when it ships too)                                                                   |
| cfonts font definitions              | unknown           | GPL-3.0-or-later               | @opentui/core                                      | `https://raw.githubusercontent.com/dominikwilkowski/cfonts/v3.3.1nodejs/LICENSE`; copyright from that tag's `nodejs/README.md`                                          |
| tree-sitter-javascript               | 0.25.0            | MIT                            | @opentui/core (assets)                             | `https://raw.githubusercontent.com/tree-sitter/tree-sitter-javascript/v0.25.0/LICENSE`                                                                                  |
| tree-sitter-typescript               | 0.23.2            | MIT                            | @opentui/core (assets)                             | `https://raw.githubusercontent.com/tree-sitter/tree-sitter-typescript/v0.23.2/LICENSE`; covers `tree-sitter-typescript.wasm` and `tree-sitter-tsx.wasm`                 |
| tree-sitter-markdown                 | 0.5.1             | MIT                            | @opentui/core (assets)                             | `https://raw.githubusercontent.com/tree-sitter-grammars/tree-sitter-markdown/v0.5.1/LICENSE`; also names `assets/markdown/highlights.scm` (see below)                   |
| tree-sitter-zig                      | 1.1.2             | MIT                            | @opentui/core (assets)                             | `https://raw.githubusercontent.com/tree-sitter-grammars/tree-sitter-zig/v1.1.2/LICENSE`                                                                                 |
| nvim-treesitter queries              | unknown           | Apache-2.0                     | @opentui/core (assets)                             | `https://raw.githubusercontent.com/nvim-treesitter/nvim-treesitter/cf12346a3414fa1b06af75c79faebe7f76df080a/LICENSE` (`master` head on 2026-10-17)                      |
| Helix markdown highlights query      | unknown           | MPL-2.0                        | @opentui/core (assets)                             | Helix `LICENSE` at `06d7f5d1` (blob `a612ad98`, unchanged at Helix `master` on 2026-10-17); `helix/SOURCE`, written here; the shipped query, read from `@opentui/core`  |
| Emscripten                           | 4.0.4             | MIT OR NCSA                    | web-tree-sitter                                    | `https://raw.githubusercontent.com/emscripten-core/emscripten/4.0.4/LICENSE`; version from tree-sitter `v0.25.10` `cli/loader/emscripten-version`                       |
| musl libc (as bundled in Emscripten) | 1.2.5             | MIT                            | web-tree-sitter                                    | `https://raw.githubusercontent.com/emscripten-core/emscripten/4.0.4/system/lib/libc/musl/COPYRIGHT`; version from that tag's `system/lib/libc/musl/VERSION`             |
| ICU UTF-8 and UTF-16 macros          | 552b01f           | Unicode-DFS-2016               | web-tree-sitter                                    | `https://raw.githubusercontent.com/tree-sitter/tree-sitter/v0.25.10/lib/src/unicode/LICENSE`; version from that tag's `lib/src/unicode/ICU_SHA`                         |
| Ghostty (ghostty-vt) and uucode      | aeda37b           | MIT AND Unicode-3.0            | native packages                                    | installed `LICENSE-GHOSTTY` (also covers uucode, the Hoehrmann UTF-8 decoder and Unicode data)                                                                          |
| Wuffs                                | 0.3.4             | Apache-2.0                     | native packages                                    | installed `LICENSE-WUFFS`                                                                                                                                               |
| stb_image, stb_image_resize2         | 2.30, 2.18        | MIT OR Unlicense               | native packages                                    | installed `LICENSE-STB`                                                                                                                                                 |
| libwebp                              | 1.6.0             | BSD-3-Clause                   | native packages                                    | installed `LICENSE-LIBWEBP`, `PATENTS-LIBWEBP`, `AUTHORS-LIBWEBP`                                                                                                       |
| Little CMS                           | 2.19.1            | MIT                            | native packages                                    | installed `LICENSE-LCMS2`                                                                                                                                               |
| Yoga                                 | 41118bd (patched) | MIT                            | native packages                                    | installed `LICENSE-YOGA`; version from OpenTUI v0.9.19 `update-zig-deps.sh` `YOGA_COMMIT`, with OpenTUI's patches (`zig-deps.md`)                                       |
| miniaudio                            | 0.11.22           | Unlicense OR MIT-0             | native packages                                    | license block at the end of `repos/opentui/packages/native/src/vendor/miniaudio/miniaudio.h` (lines 93421-93467); the header is unchanged at OpenTUI v0.9.19            |
| FFmpeg                               | 9.0.2             | LGPL-2.1-or-later              | native packages                                    | installed `LICENSE-FFMPEG` and `FFMPEG-SOURCE.md` (source tarball, SHA-256 and relinking notes)                                                                         |
| zlib                                 | 1.4               | Zlib                           | native packages                                    | installed `LICENSE-ZLIB`                                                                                                                                                |
| Zig standard library and compiler-rt | 0.17.1            | MIT                            | native packages                                    | installed `LICENSE-ZIG`; version from OpenTUI v0.9.19 `.zig-version`                                                                                                    |
| LLVM libc++, libc++abi               | 22 (Zig 0.17.1)   | Apache-2.0 WITH LLVM-exception | native packages                                    | `https://codeberg.org/ziglang/zig/raw/tag/0.17.1/lib/libcxx/LICENSE.TXT` and `lib/libcxxabi/LICENSE.TXT` (byte-identical to the 0.16.0 texts); `_LIBCPP_VERSION 220108` |
| LLVM libunwind                       | 22 (Zig 0.17.1)   | Apache-2.0 WITH LLVM-exception | Linux native packages                              | `https://codeberg.org/ziglang/zig/raw/tag/0.17.1/lib/libunwind/LICENSE.TXT`                                                                                             |
| isaac.js                             | unknown           | MIT                            | effect (`dist/Random.js`)                          | MIT text with the in-file copyright line; upstream `rubycon/isaac.js` has no LICENSE file (npm `isaac@0.0.5` declares MIT)                                              |
| isaacCSPRNG                          | unknown           | BSD-3-Clause                   | effect (`dist/Random.js`)                          | the in-file notice, lines 255-260 of `node_modules/effect/dist/Random.js`                                                                                               |
| Node.js                              | unknown           | MIT                            | effect (`Path.js`, `queryString.js`)               | the two leading MIT sections of `https://raw.githubusercontent.com/nodejs/node/v24.11.0/LICENSE`                                                                        |
| @fastify/cookie                      | unknown           | MIT                            | effect (`http/Cookies.js`)                         | npm `@fastify/cookie@11.1.3` `LICENSE`                                                                                                                                  |
| ini                                  | 7.0.0             | ISC                            | effect (`encoding/Ini.js`)                         | npm `ini@7.0.0` `LICENSE`                                                                                                                                               |
| find-my-way                          | unknown           | MIT                            | effect (`FindMyWay/internal/router.js`)            | npm `find-my-way@9.10.0` `LICENSE`                                                                                                                                      |
| fast-querystring                     | unknown           | MIT                            | effect (`FindMyWay/internal/queryString.js`)       | npm `fast-querystring@1.1.2` `LICENSE`                                                                                                                                  |
| fast-content-type-parse              | unknown           | MIT                            | effect (`MultipartParser/internal/contentType.js`) | npm `fast-content-type-parse@4.0.1` `LICENSE`                                                                                                                           |
| dotenv, dotenv-expand                | unknown           | BSD-2-Clause                   | effect (`ConfigProvider.js`)                       | npm `dotenv@16.4.5` and `dotenv-expand@11.0.6` `LICENSE`                                                                                                                |
| toml                                 | 4.1.2             | MIT                            | effect (`encoding/Toml.js`)                        | npm `toml@4.1.2` `LICENSE`                                                                                                                                              |
| yaml                                 | 2.9.0             | ISC                            | effect (`encoding/Yaml.js`)                        | npm `yaml@2.9.0` `LICENSE`                                                                                                                                              |
| mime                                 | 4.1.0             | MIT                            | effect (`http/internal/mimeTypes.js`)              | npm `mime@4.1.0` `LICENSE`                                                                                                                                              |
| noble-ciphers                        | 2.4.0             | MIT                            | effect (`crypto/internal/chacha.js`)               | npm `@noble/ciphers@2.4.0` `LICENSE`                                                                                                                                    |
| compare-versions                     | 5.0.3             | MIT                            | react-devtools-core                                | npm `compare-versions@5.0.3` `LICENSE`; version from react `3cde211` (the 7.0.1 `gitHead`) `yarn.lock`                                                                  |
| lru-cache                            | 5.1.1             | ISC                            | react-devtools-core                                | npm `lru-cache@5.1.1` `LICENSE`                                                                                                                                         |
| yallist                              | 3.1.1             | ISC                            | react-devtools-core                                | npm `yallist@3.1.1` `LICENSE`                                                                                                                                           |
| error-stack-parser                   | unknown           | MIT                            | react-devtools-core                                | npm `error-stack-parser@2.1.4` `LICENSE`                                                                                                                                |
| stackframe                           | unknown           | MIT                            | react-devtools-core                                | npm `stackframe@1.3.4` `LICENSE`                                                                                                                                        |
| process                              | 0.11.10           | MIT                            | react-devtools-core                                | npm `process@0.11.10` `LICENSE`; pinned in react-devtools-core's devDependencies at `3cde211`                                                                           |
| regenerator-runtime                  | unknown           | MIT                            | react-devtools-core                                | npm `regenerator-runtime@0.13.11` `LICENSE`                                                                                                                             |
| @babel/helpers                       | unknown           | MIT                            | react-devtools-core                                | npm `@babel/helpers@7.26.10` `LICENSE`                                                                                                                                  |
| react-devtools-core (package text)   | 7.0.1             | MIT                            | itself                                             | `https://raw.githubusercontent.com/facebook/react/3cde211b0cb1c707114c27d7fd23683d02086e31/LICENSE`                                                                     |

npm tarballs come from `https://registry.npmjs.org/<name>/-/<name>-<version>.tgz`.

How the components were found:

- `@opentui/core` 0.9.19 bundles carry Bun module-path comments for ansi-regex, bun-ffi-structs, diff, emoji-regex,
  get-east-asian-width, string-width and strip-ansi (the `chunk-bun-*.js` files and `index.bun.js`) and
  web-tree-sitter (`parser.worker.js`). marked, inlined up to 0.5.14, is gone. The font objects come from cfonts (`repos/opentui/packages/core/src/lib/ascii.font.ts`).
  The grammar and query sources are in `repos/opentui/packages/core/src/lib/tree-sitter/parsers-config.ts`; each
  `.scm` file's first line names the query it came from. 0.9.12 added `assets/typescriptreact/`:
  `tree-sitter-tsx.wasm` from the tree-sitter-typescript v0.23.2 release, and a highlights query built from
  nvim-treesitter's `ecma` and `typescript` queries on `master` and its `jsx` query at `a8c082b4` (OpenTUI v0.9.12
  `parsers-config.ts`). Every other asset is byte-identical to v0.5.14.
- The markdown highlights query (`assets/markdown/highlights.scm`, 150 lines, SHA-256 `f3b02df1a921...`) is
  OpenTUI's local copy, added in OpenTUI `53017b68` (2025-10-31) and unchanged at `v0.9.19`. Its body after OpenTUI's
  first line is nvim-treesitter `master` `93ce9feb4fabbb37b3e7f47d80f27be778f4d956` (2025-02-25, still the `master`
  version on 2026-10-17, and identical to `main`'s first `runtime/queries/markdown/highlights.scm`, `692b051b`), with
  one OpenTUI change: the six ATX heading patterns become a whole-heading capture at priority 90 plus a concealed
  marker. No nvim-treesitter revision on `main` or `master` matches the body exactly; `93ce9feb` differs in 38 diff
  lines, all in that block. Its second line, `;From MDeiml/tree-sitter-markdown & Helix`, comes from nvim-treesitter
  `680807fa6a482c639119098bc48ca3831c66db13` (2023-05-13, Christian Clason, "also add a few queries from Helix").
  That commit added the per-level setext and ATX heading patterns and `(info_string) @label`. In Helix they come
  from `d5ba0b516263f08116c43eb0796b1027b094dabd` (2022-02-21, the per-level heading patterns, helix #1618),
  `ea04220874a262c2a2d64f8eb9e9cb3124eb0886` (2022-08-06, Matthias Deiml, the `(paragraph)` child of the setext
  patterns) and `c5600c9c0154df1ed20eb0eb16dfaa8c09447a2f` (2022-07-01, `(info_string) @label`), and Helix
  `06d7f5d1`, its `master` when nvim-treesitter took them, has both. Helix is MPL-2.0 (its root `LICENSE`, and
  `license = "MPL-2.0"` in each `helix-*` crate); the query file carries no notice of its own. Of those expressions
  the shipped file still holds `(info_string) @label` verbatim and the two setext patterns (Helix captures the
  underline as `@markup.heading.marker`, the shipped file as `@markup.heading.1` and `.2`); its ATX patterns no
  longer have Helix's form. So the notices list a Helix component under MPL-2.0 and reproduce the shipped query in
  full in it, with where else the exact file can be obtained, because the copy embedded in the binary is not
  discoverable.
- The "MDeiml/tree-sitter-markdown" credit goes back to MDeiml's own query file (tree-sitter-markdown `10df88f`,
  2021-12-01), which nvim-treesitter took in `387a8f38` (2021-12-14) and Matthias Deiml later rewrote in
  nvim-treesitter itself (`002084b1`, 2022-06-26). The shipped list-marker, code-fence, link, block-continuation and
  escape groups still have that shape. MDeiml's repository is tree-sitter-markdown, whose MIT text and
  `Copyright (c) 2021 Matthias Deiml` the grammar entry already carries, so that entry also names the query file.
- `libopentui.so` holds Yoga (about 230 `yoga` strings), miniaudio (about 1,170 `ma_` symbols), libc++abi strings,
  `libunwind` strings, FFmpeg (`libavcodec`, `libswscale` source paths) and zlib (`inflate 1.4 Copyright 1995-2026
  Mark Adler`). From 0.9.12 OpenTUI statically links a decode-only FFmpeg 9.0.2 build and zlib for native video
  on every target (zlib 1.4 from 0.9.13); `FFMPEG-SOURCE.md` in each native package records the build. The dylib holds the same FFmpeg
  strings. `LICENSE-GDTOA` and `LICENSE-MINGW-W64` cover OpenTUI's Windows libraries only, so no efftui target lists
  them; `build.zig` sets `link_libcpp` and builds `miniaudio_shim.c` for every OS, and ghostty-vt with
  `simd = false`, so Highway and simdutf are not linked. The darwin dylib links CoreAudio and AudioToolbox and holds
  libc++abi strings but no `libunwind` strings. glibc is dynamically linked (`NEEDED libc.so.6`).
- `web-tree-sitter/tree-sitter.wasm` is statically linked by Emscripten 4.0.4. Its `name` section lists, besides
  tree-sitter, musl's stdio, `printf`, string and wide-character functions (`towlower` with musl's case tables),
  dlmalloc, and Emscripten's own `sbrk`, stack and WASI wrappers; it imports only `env` and
  `wasi_snapshot_preview1`. dlmalloc is Doug Lea's public-domain (CC0) allocator (`system/lib/dlmalloc.c` at 4.0.4)
  and needs no notice; Emscripten's own code is covered by the Emscripten entry. No compiler-rt function appears in
  the name section. tree-sitter's lexer uses the ICU macros it vendors in `lib/src/unicode/`.
- `react-devtools-core/dist/backend.js` is a webpack bundle: concatenated-module markers name compare-versions and
  lru-cache; its modules are react-debug-tools and react (Meta), error-stack-parser, stackframe, lru-cache, yallist
  and the `process` shim; it carries regenerator-runtime and Babel helpers inline.
- effect's ported code was found from in-file notices and "adapted from" / "taken from" comments: `Random.js`,
  `Path.js`, `http/Cookies.js`, `encoding/Ini.js`, `http/FindMyWay/internal/{router,queryString}.js`,
  `http/MultipartParser/internal/contentType.js`, `encoding/{Toml,Yaml}.js`, `http/internal/mimeTypes.js`,
  `crypto/internal/chacha.js`, and `ConfigProvider.js`, whose dotenv parser uses dotenv's line pattern and
  dotenv-expand's expansion without an in-file notice. Each of the three files added in effect 4.1, and
  `encoding/Yaml.js`, whose notice was added in 4.2, names its upstream version in its header.

## Unresolved

- **cfonts (GPL-3.0-or-later).** `@opentui/core` embeds seven font definitions taken from cfonts (audit finding
  `cfonts`). cfonts is GPL-3.0-or-later since 3.0.0 and GPL-2.0 before; which version the fonts came from, and whether
  font data is copyrightable expression under that license, is not settled. Listing it in the notices does not clear
  the release.
- **Query revisions.** OpenTUI takes its `.scm` queries from tree-sitter-javascript and nvim-treesitter. The
  `markdown_inline` highlights query is OpenTUI's own copy of nvim-treesitter
  `99ddf573531c4dbe53f743ecbc1595af5eb1d32f` (`parsers-config.ts` and the shipped file's first line name that
  revision), and the `markdown` highlights query is OpenTUI's modified copy of nvim-treesitter `93ce9feb` (above);
  the other four come from `master` without a pinned revision. The nvim-treesitter text is from its `master` head on
  2026-10-17.
- **Helix expressions.** Which Helix revision nvim-treesitter copied from is not recorded; `06d7f5d1` is Helix
  `master` at that commit's author date. Helix has both setext patterns and `(info_string) @label` in this form from
  `ea042208` (2022-08-06, which changed `heading_content` to `paragraph`) through its `master` on 2026-10-17
  (`ba40e547`). Whether one line and two short patterns are protected expression under MPL-2.0 is not settled here;
  the Helix entry is the conservative listing, not a legal conclusion.
- **Versions inside react-devtools-core.** The bundle does not record the versions it inlined. compare-versions and
  process are pinned by the react `3cde211` lockfile and manifest; lru-cache 5.1.1 and yallist 3.1.1 are inferred
  from the transpiled class shape and that lockfile; error-stack-parser, stackframe, regenerator-runtime and Babel
  helpers are unknown, and their texts come from the newest lockfile candidate.
- **FFmpeg (LGPL-2.1-or-later, owner decision).** From `@opentui/core` 0.9.12 every native library statically links
  FFmpeg 9.0.2, which efftui never calls. The notices carry the LGPL text and OpenTUI's `FFMPEG-SOURCE.md`, which
  names the exact source tarball and its SHA-256. LGPL-2.1 section 6 also asks that users can relink the library with a
  modified FFmpeg; `libopentui` is a separate shared library inside the binary, and OpenTUI loads a replacement from
  `OPENTUI_LIB_PATH`. Whether that meets the obligation for a single-file binary is not settled here; listing FFmpeg
  does not clear the release.
- **Texts added because upstream packages omit them.** The native packages ship no miniaudio text and no separate
  libc++abi or libunwind text although the libraries embed that code; those texts are committed here. effect's ported code (isaac.js,
  isaacCSPRNG, Node.js, fastify-cookie, ini, find-my-way, fast-querystring, fast-content-type-parse, dotenv,
  dotenv-expand, toml, yaml, mime, noble-ciphers) has no license file in the effect package. web-tree-sitter ships no musl or ICU text although
  `tree-sitter.wasm` embeds both. The isaac.js text is the MIT license with the in-file
  copyright line, because upstream has no license file.
- **Other targets.** The darwin-arm64 and linux-arm64 inventories were not built on this machine. Their native packages'
  files were checked from the npm 0.9.19 tarballs (same license files, byte-identical, as linux-x64), and the dylib
  and the arm64 `.so` show the same embedded libraries. Verify both on the release `workflow_dispatch` proof run, which
  runs `release build` on every target.
- **Startup objects.** Zig links the C runtime's startup objects (`crti.o` and friends) into shared libraries; they
  are not listed.
- **Bun runtime.** The Bun runtime in every binary is owned by the Bun licensing work under `licenses/bun/`.
- **Theme palettes (owner decision).** `src/theme/catalog.ts` ships colour values taken from theme palettes, which
  `docs/credits.md` credits as a courtesy only. Among them are palettes from Apache-2.0 sources (tokyonight.nvim,
  IntelliJ) and from hackerman.nvim, which declares no license. The notices list none of them. Whether colour values
  need a notice entry is for the owner to decide.
