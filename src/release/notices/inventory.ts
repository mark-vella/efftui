import * as Option from "effect/Option"

import * as Notices from "./notices.ts"

const npm = (
  fields: Pick<Notices.Package, "name" | "version" | "license" | "copyright" | "source"> & Partial<Notices.Package>,
): Notices.Package => ({
  texts: [Notices.Text.Installed({ file: "LICENSE" })],
  targets: Option.none(),
  assets: [],
  accounts: [],
  components: [],
  ...fields,
})

const nested = (
  fields: Pick<Notices.Component, "name" | "version" | "license" | "copyright" | "source" | "texts"> &
    Partial<Notices.Component>,
): Notices.Component => ({ assets: [], inlines: [], ...fields })

const committed = (file: string) => [Notices.Text.Committed({ file })] as const

const meta = ["Copyright (c) Meta Platforms, Inc. and affiliates."]

const effectful = ["Copyright (c) 2023 Effectful Technologies Inc"]

const opentui = ["Copyright (c) 2025 opentui"]

const sindreSorhus = ["Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)"]

const xstate = ["Copyright (c) 2015 David Khourshid"]

const nativeComponents = (llvm: ReadonlyArray<Notices.Component>) => [
  nested({
    name: "FFmpeg",
    version: Option.some("9.0.2"),
    license: "LGPL-2.1-or-later",
    copyright: ["The FFmpeg developers"],
    source: "https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz",
    texts: [Notices.Text.Installed({ file: "LICENSE-FFMPEG" }), Notices.Text.Installed({ file: "FFMPEG-SOURCE.md" })],
  }),
  nested({
    name: "Ghostty (ghostty-vt) and uucode",
    version: Option.some("aeda37b305ee3d897ff1bfeddfe39d7fa9366a74"),
    license: "MIT AND Unicode-3.0",
    copyright: [
      "Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors",
      "Copyright (c) 2026 Jacob Sandlund",
      "Copyright (c) 2008-2009 Bjoern Hoehrmann <bjoern@hoehrmann.de>",
      "Copyright (c) 1991-2025 Unicode, Inc.",
    ],
    source: "https://github.com/ghostty-org/ghostty",
    texts: [Notices.Text.Installed({ file: "LICENSE-GHOSTTY" })],
  }),
  nested({
    name: "Little CMS",
    version: Option.some("2.19.1"),
    license: "MIT",
    copyright: ["Copyright (c) 2023 Marti Maria Saguer"],
    source: "https://github.com/mm2/Little-CMS",
    texts: [Notices.Text.Installed({ file: "LICENSE-LCMS2" })],
  }),
  nested({
    name: "Wuffs",
    version: Option.some("0.3.4"),
    license: "Apache-2.0",
    copyright: ["Copyright 2017 The Wuffs Authors."],
    source: "https://github.com/google/wuffs",
    texts: [Notices.Text.Installed({ file: "LICENSE-WUFFS" })],
  }),
  nested({
    name: "Yoga",
    version: Option.some("41118bd3a86c637fdb43a90fd596e78375137d0f (with OpenTUI patches)"),
    license: "MIT",
    copyright: ["Copyright (c) Facebook, Inc. and its affiliates."],
    source: "https://github.com/facebook/yoga",
    texts: [Notices.Text.Installed({ file: "LICENSE-YOGA" })],
  }),
  nested({
    name: "Zig standard library and compiler-rt",
    version: Option.some("0.17.1"),
    license: "MIT",
    copyright: ["Copyright (c) Zig contributors"],
    source: "https://codeberg.org/ziglang/zig",
    texts: [Notices.Text.Installed({ file: "LICENSE-ZIG" })],
  }),
  nested({
    name: "zlib",
    version: Option.some("1.4"),
    license: "Zlib",
    copyright: ["Copyright (C) 1995-2026 Jean-loup Gailly and Mark Adler"],
    source: "https://zlib.net",
    texts: [Notices.Text.Installed({ file: "LICENSE-ZLIB" })],
  }),
  nested({
    name: "libwebp",
    version: Option.some("1.6.0"),
    license: "BSD-3-Clause",
    copyright: ["Copyright (c) 2010, Google Inc. All rights reserved."],
    source: "https://chromium.googlesource.com/webm/libwebp",
    texts: [
      Notices.Text.Installed({ file: "LICENSE-LIBWEBP" }),
      Notices.Text.Installed({ file: "PATENTS-LIBWEBP" }),
      Notices.Text.Installed({ file: "AUTHORS-LIBWEBP" }),
    ],
  }),
  nested({
    name: "miniaudio",
    version: Option.some("0.11.22"),
    license: "Unlicense OR MIT-0",
    copyright: ["Copyright 2025 David Reid"],
    source: "https://github.com/mackron/miniaudio",
    texts: committed("miniaudio/LICENSE"),
  }),
  nested({
    name: "stb_image",
    version: Option.some("2.30"),
    license: "MIT OR Unlicense",
    copyright: ["Copyright (c) 2017 Sean Barrett"],
    source: "https://github.com/nothings/stb",
    texts: [Notices.Text.Installed({ file: "LICENSE-STB" })],
  }),
  nested({
    name: "stb_image_resize2",
    version: Option.some("2.18"),
    license: "MIT OR Unlicense",
    copyright: ["Copyright (c) 2017 Sean Barrett"],
    source: "https://github.com/nothings/stb",
    texts: [Notices.Text.Installed({ file: "LICENSE-STB" })],
  }),
  ...llvm,
]

const llvmLibrary = (name: string, text: string) =>
  nested({
    name: `LLVM ${name}`,
    version: Option.some("22 (bundled with Zig 0.17.1)"),
    license: "Apache-2.0 WITH LLVM-exception",
    copyright: ["Copyright (c) 2009-2019 by the contributors listed in CREDITS.TXT"],
    source: "https://github.com/llvm/llvm-project",
    texts: committed(text),
  })

const libcxx = [llvmLibrary("libc++", "llvm-libcxx/LICENSE"), llvmLibrary("libc++abi", "llvm-libcxxabi/LICENSE")]

const linuxNative = nativeComponents([...libcxx, llvmLibrary("libunwind", "llvm-libunwind/LICENSE")])

const nativePackage = (input: {
  readonly name: string
  readonly target: Notices.Package["targets"]
  readonly library: string
  readonly components: ReadonlyArray<Notices.Component>
}) => {
  const { name, target, library, components } = input

  return npm({
    name,
    version: "0.9.19",
    license: "MIT",
    copyright: opentui,
    source: "https://github.com/anomalyco/opentui",
    targets: target,
    assets: [library],
    components,
  })
}

const treeSitterGrammar = (input: {
  readonly name: string
  readonly version: string
  readonly copyright: string
  readonly source: string
  readonly assets: ReadonlyArray<string>
}) => {
  const { name, version, copyright, source, assets } = input

  return nested({
    name,
    version: Option.some(version),
    license: "MIT",
    copyright: [copyright],
    source,
    texts: committed(`${name}/LICENSE`),
    assets,
  })
}

const inlinedPackage = (input: {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly copyright: ReadonlyArray<string>
  readonly source: string
}) => {
  const { name, version, license, copyright, source } = input

  return nested({
    name,
    version: Option.some(version),
    license,
    copyright,
    source,
    texts: committed(`${name}/LICENSE`),
    inlines: [name],
  })
}

const emscripten = nested({
  name: "Emscripten",
  version: Option.some("4.0.4"),
  license: "MIT OR NCSA",
  copyright: ["Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file."],
  source: "https://github.com/emscripten-core/emscripten",
  texts: committed("emscripten/LICENSE"),
})

const emscriptenMusl = nested({
  name: "musl libc (as bundled in Emscripten)",
  version: Option.some("1.2.5"),
  license: "MIT",
  copyright: ["Copyright © 2005-2020 Rich Felker, et al."],
  source: "https://musl.libc.org",
  texts: committed("musl/COPYRIGHT"),
})

const treeSitterIcu = nested({
  name: "ICU UTF-8 and UTF-16 macros (as vendored in tree-sitter)",
  version: Option.some("552b01f61127d30d6589aa4bf99468224979b661"),
  license: "Unicode-DFS-2016",
  copyright: ["Copyright © 1991-2019 Unicode, Inc. All rights reserved."],
  source: "https://github.com/unicode-org/icu",
  texts: committed("icu/LICENSE"),
})

export const inventory: ReadonlyArray<Notices.Package> = [
  npm({
    name: "@effect/atom-react",
    version: "4.2.2",
    license: "MIT",
    copyright: ["Copyright (c) 2023-present The Contributors"],
    source: "https://github.com/Effect-TS/effect",
  }),
  npm({
    name: "@effect/platform-bun",
    version: "4.2.2",
    license: "MIT",
    copyright: effectful,
    source: "https://github.com/Effect-TS/effect",
  }),
  npm({
    name: "@effect/platform-node-shared",
    version: "4.2.2",
    license: "MIT",
    copyright: effectful,
    source: "https://github.com/Effect-TS/effect",
  }),
  npm({
    name: "@effect/ui-opentui",
    version: "4.2.2",
    license: "MIT",
    copyright: effectful,
    source: "https://github.com/Effect-TS/effect",
  }),
  npm({
    name: "@opentui/core",
    version: "0.9.19",
    license: "MIT",
    copyright: opentui,
    source: "https://github.com/anomalyco/opentui",
    assets: ["parser.worker.js"],
    components: [
      nested({
        name: "Helix markdown highlights query",
        version: Option.none(),
        license: "MPL-2.0",
        copyright: ["The Helix contributors"],
        source:
          "https://github.com/helix-editor/helix/blob/06d7f5d100fdcc99f4cdfda879898b2d488d8d7c/runtime/queries/markdown/highlights.scm",
        texts: [
          Notices.Text.Committed({ file: "helix/LICENSE" }),
          Notices.Text.Committed({ file: "helix/SOURCE" }),
          Notices.Text.Installed({ file: "assets/markdown/highlights.scm" }),
        ],
        assets: ["assets/markdown/highlights.scm"],
      }),
      inlinedPackage({
        name: "ansi-regex",
        version: "6.2.2",
        license: "MIT",
        copyright: sindreSorhus,
        source: "https://github.com/chalk/ansi-regex",
      }),
      inlinedPackage({
        name: "bun-ffi-structs",
        version: "0.3.1",
        license: "MIT",
        copyright: ["Copyright 2025 Anomaly"],
        source: "https://github.com/anomalyco/bun-ffi-structs",
      }),
      nested({
        name: "cfonts font definitions",
        version: Option.none(),
        license: "GPL-3.0-or-later",
        copyright: ["Copyright (c) Dominik Wilkowski."],
        source: "https://github.com/dominikwilkowski/cfonts",
        texts: committed("cfonts/LICENSE"),
      }),
      inlinedPackage({
        name: "diff",
        version: "9.0.0",
        license: "BSD-3-Clause",
        copyright: ["Copyright (c) 2009-2015, Kevin Decker <kpdecker@gmail.com>"],
        source: "https://github.com/kpdecker/jsdiff",
      }),
      inlinedPackage({
        name: "emoji-regex",
        version: "10.6.0",
        license: "MIT",
        copyright: ["Copyright Mathias Bynens <https://mathiasbynens.be/>"],
        source: "https://github.com/mathiasbynens/emoji-regex",
      }),
      inlinedPackage({
        name: "get-east-asian-width",
        version: "1.4.0",
        license: "MIT",
        copyright: sindreSorhus,
        source: "https://github.com/sindresorhus/get-east-asian-width",
      }),
      nested({
        name: "nvim-treesitter queries",
        version: Option.none(),
        license: "Apache-2.0",
        copyright: ["The nvim-treesitter contributors"],
        source: "https://github.com/nvim-treesitter/nvim-treesitter",
        texts: committed("nvim-treesitter/LICENSE"),
        assets: [
          "assets/markdown/highlights.scm",
          "assets/markdown/injections.scm",
          "assets/markdown_inline/highlights.scm",
          "assets/typescript/highlights.scm",
          "assets/typescriptreact/highlights.scm",
          "assets/zig/highlights.scm",
        ],
      }),
      inlinedPackage({
        name: "string-width",
        version: "7.2.0",
        license: "MIT",
        copyright: sindreSorhus,
        source: "https://github.com/sindresorhus/string-width",
      }),
      inlinedPackage({
        name: "strip-ansi",
        version: "7.1.2",
        license: "MIT",
        copyright: sindreSorhus,
        source: "https://github.com/chalk/strip-ansi",
      }),
      treeSitterGrammar({
        name: "tree-sitter-javascript",
        version: "0.25.0",
        copyright: "Copyright (c) 2014 Max Brunsfeld",
        source: "https://github.com/tree-sitter/tree-sitter-javascript",
        assets: ["assets/javascript/tree-sitter-javascript.wasm", "assets/javascript/highlights.scm"],
      }),
      treeSitterGrammar({
        name: "tree-sitter-markdown",
        version: "0.5.1",
        copyright: "Copyright (c) 2021 Matthias Deiml",
        source: "https://github.com/tree-sitter-grammars/tree-sitter-markdown",
        assets: [
          "assets/markdown/tree-sitter-markdown.wasm",
          "assets/markdown_inline/tree-sitter-markdown_inline.wasm",
          "assets/markdown/highlights.scm",
        ],
      }),
      treeSitterGrammar({
        name: "tree-sitter-typescript",
        version: "0.23.2",
        copyright: "Copyright (c) 2017 Max Brunsfeld",
        source: "https://github.com/tree-sitter/tree-sitter-typescript",
        assets: ["assets/typescript/tree-sitter-typescript.wasm", "assets/typescriptreact/tree-sitter-tsx.wasm"],
      }),
      treeSitterGrammar({
        name: "tree-sitter-zig",
        version: "1.1.2",
        copyright: "Copyright (c) 2024 Amaan Qureshi <amaanq12@gmail.com>",
        source: "https://github.com/tree-sitter-grammars/tree-sitter-zig",
        assets: ["assets/zig/tree-sitter-zig.wasm"],
      }),
      inlinedPackage({
        name: "web-tree-sitter",
        version: "0.25.10",
        license: "MIT",
        copyright: ["Copyright (c) 2018-2024 Max Brunsfeld"],
        source: "https://github.com/tree-sitter/tree-sitter",
      }),
    ],
  }),
  nativePackage({
    name: "@opentui/core-darwin-arm64",
    target: Option.some(["darwin-arm64"]),
    library: "libopentui.dylib",
    components: nativeComponents(libcxx),
  }),
  nativePackage({
    name: "@opentui/core-linux-arm64",
    target: Option.some(["linux-arm64"]),
    library: "libopentui.so",
    components: linuxNative,
  }),
  nativePackage({
    name: "@opentui/core-linux-x64",
    target: Option.some(["linux-x64"]),
    library: "libopentui.so",
    components: linuxNative,
  }),
  npm({
    name: "@opentui/keymap",
    version: "0.9.19",
    license: "MIT",
    copyright: opentui,
    source: "https://github.com/anomalyco/opentui",
  }),
  npm({
    name: "@opentui/react",
    version: "0.9.19",
    license: "MIT",
    copyright: opentui,
    source: "https://github.com/anomalyco/opentui",
  }),
  npm({
    name: "@xstate/effect",
    version: "1.0.0-beta.7",
    license: "MIT",
    copyright: xstate,
    source: "https://github.com/statelyai/xstate",
  }),
  npm({
    name: "effect",
    version: "4.2.2",
    license: "MIT",
    copyright: effectful,
    source: "https://github.com/Effect-TS/effect",
    accounts: [
      "dist/ConfigProvider.js",
      "dist/Path.js",
      "dist/Random.js",
      "dist/crypto/internal/chacha.js",
      "dist/http/Cookies.js",
      "dist/http/FindMyWay/internal/queryString.js",
      "dist/http/FindMyWay/internal/router.js",
      "dist/http/MultipartParser/internal/contentType.js",
      "dist/http/internal/mimeTypes.js",
    ],
    components: [
      nested({
        name: "@fastify/cookie",
        version: Option.none(),
        license: "MIT",
        copyright: ["Copyright (c) 2017-present The Fastify team <https://github.com/fastify/fastify#team>"],
        source: "https://github.com/fastify/fastify-cookie",
        texts: committed("fastify-cookie/LICENSE"),
      }),
      nested({
        name: "Node.js",
        version: Option.none(),
        license: "MIT",
        copyright: [
          "Copyright Node.js contributors. All rights reserved.",
          "Copyright Joyent, Inc. and other Node contributors. All rights reserved.",
        ],
        source: "https://github.com/nodejs/node",
        texts: committed("nodejs/LICENSE"),
      }),
      nested({
        name: "dotenv",
        version: Option.none(),
        license: "BSD-2-Clause",
        copyright: ["Copyright (c) 2015, Scott Motte"],
        source: "https://github.com/motdotla/dotenv",
        texts: committed("dotenv/LICENSE"),
      }),
      nested({
        name: "dotenv-expand",
        version: Option.none(),
        license: "BSD-2-Clause",
        copyright: ["Copyright (c) 2016, Scott Motte"],
        source: "https://github.com/motdotla/dotenv-expand",
        texts: committed("dotenv-expand/LICENSE"),
      }),
      nested({
        name: "fast-content-type-parse",
        version: Option.none(),
        license: "MIT",
        copyright: ["Copyright (c) 2023-present The Fastify team <https://github.com/fastify/fastify#team>"],
        source: "https://github.com/fastify/fast-content-type-parse",
        texts: committed("fast-content-type-parse/LICENSE"),
      }),
      nested({
        name: "fast-querystring",
        version: Option.none(),
        license: "MIT",
        copyright: ["Copyright (c) 2022 Yagiz Nizipli"],
        source: "https://github.com/anonrig/fast-querystring",
        texts: committed("fast-querystring/LICENSE"),
      }),
      nested({
        name: "find-my-way",
        version: Option.none(),
        license: "MIT",
        copyright: ["Copyright (c) 2017-2019 Tomas Della Vedova"],
        source: "https://github.com/delvedor/find-my-way",
        texts: committed("find-my-way/LICENSE"),
      }),
      nested({
        name: "isaac.js",
        version: Option.none(),
        license: "MIT",
        copyright: ["Copyright (c) 2012 Yves-Marie K. Rinquin"],
        source: "https://github.com/rubycon/isaac.js",
        texts: committed("isaac/LICENSE"),
      }),
      nested({
        name: "isaacCSPRNG",
        version: Option.none(),
        license: "BSD-3-Clause",
        copyright: ['Copyright (c) 2018, William P. "Mac" McMeans'],
        source: "https://github.com/macmcmeans/isaacCSPRNG",
        texts: committed("isaac-csprng/LICENSE"),
      }),
      nested({
        name: "mime",
        version: Option.some("4.1.0"),
        license: "MIT",
        copyright: ["Copyright (c) 2023 Robert Kieffer"],
        source: "https://github.com/broofa/mime",
        texts: committed("mime/LICENSE"),
      }),
      nested({
        name: "noble-ciphers",
        version: Option.some("2.4.0"),
        license: "MIT",
        copyright: [
          "Copyright (c) 2022 Paul Miller (https://paulmillr.com)",
          "Copyright (c) 2016 Thomas Pornin <pornin@bolet.org>",
        ],
        source: "https://github.com/paulmillr/noble-ciphers",
        texts: committed("noble-ciphers/LICENSE"),
      }),
    ],
  }),
  npm({
    name: "react",
    version: "19.3.1",
    license: "MIT",
    copyright: meta,
    source: "https://github.com/facebook/react",
    accounts: ["cjs/react-jsx-runtime.production.js", "cjs/react.production.js"],
  }),
  npm({
    name: "react-devtools-core",
    version: "7.0.1",
    license: "MIT",
    copyright: meta,
    source: "https://github.com/facebook/react",
    texts: committed("react-devtools-core/LICENSE"),
    accounts: ["dist/backend.js"],
    components: [
      nested({
        name: "@babel/helpers",
        version: Option.none(),
        license: "MIT",
        copyright: ["Copyright (c) 2014-present Sebastian McKenzie and other contributors"],
        source: "https://github.com/babel/babel",
        texts: committed("babel-helpers/LICENSE"),
      }),
      inlinedPackage({
        name: "compare-versions",
        version: "5.0.3",
        license: "MIT",
        copyright: ["Copyright (c) 2015-2021 Ole Michelsen"],
        source: "https://github.com/omichelsen/compare-versions",
      }),
      nested({
        name: "error-stack-parser",
        version: Option.none(),
        license: "MIT",
        copyright: ["Copyright (c) 2017 Eric Wendelin and other contributors"],
        source: "https://github.com/stacktracejs/error-stack-parser",
        texts: committed("error-stack-parser/LICENSE"),
      }),
      inlinedPackage({
        name: "lru-cache",
        version: "5.1.1",
        license: "ISC",
        copyright: ["Copyright (c) Isaac Z. Schlueter and Contributors"],
        source: "https://github.com/isaacs/node-lru-cache",
      }),
      nested({
        name: "process",
        version: Option.some("0.11.10"),
        license: "MIT",
        copyright: ["Copyright (c) 2013 Roman Shtylman <shtylman@gmail.com>"],
        source: "https://github.com/defunctzombie/node-process",
        texts: committed("process/LICENSE"),
      }),
      nested({
        name: "regenerator-runtime",
        version: Option.none(),
        license: "MIT",
        copyright: ["Copyright (c) 2014-present, Facebook, Inc."],
        source: "https://github.com/facebook/regenerator",
        texts: committed("regenerator-runtime/LICENSE"),
      }),
      nested({
        name: "stackframe",
        version: Option.none(),
        license: "MIT",
        copyright: ["Copyright (c) 2017 Eric Wendelin and other contributors"],
        source: "https://github.com/stacktracejs/stackframe",
        texts: committed("stackframe/LICENSE"),
      }),
      nested({
        name: "yallist",
        version: Option.some("3.1.1"),
        license: "ISC",
        copyright: ["Copyright (c) Isaac Z. Schlueter and Contributors"],
        source: "https://github.com/isaacs/yallist",
        texts: committed("yallist/LICENSE"),
      }),
    ],
  }),
  npm({
    name: "react-reconciler",
    version: "0.33.0",
    license: "MIT",
    copyright: meta,
    source: "https://github.com/facebook/react",
    accounts: ["cjs/react-reconciler-constants.production.js", "cjs/react-reconciler.production.js"],
  }),
  npm({
    name: "scheduler",
    version: "0.27.0",
    license: "MIT",
    copyright: meta,
    source: "https://github.com/facebook/react",
    accounts: ["cjs/scheduler.production.js"],
  }),
  npm({
    name: "web-tree-sitter",
    version: "0.25.10",
    license: "MIT",
    copyright: ["Copyright (c) 2018-2024 Max Brunsfeld"],
    source: "https://github.com/tree-sitter/tree-sitter",
    assets: ["tree-sitter.wasm"],
    components: [emscripten, emscriptenMusl, treeSitterIcu],
  }),
  npm({
    name: "xstate",
    version: "6.0.0-beta.15",
    license: "MIT",
    copyright: xstate,
    source: "https://github.com/statelyai/xstate",
  }),
]

export const adaptations: ReadonlyArray<Notices.Adaptation> = [
  {
    name: "OpenCode",
    version: "2.0.24 (e7a34f09bfd9134dfade5a8ddb843f7030bc9a69)",
    license: "MIT",
    copyright: ["Copyright (c) 2025 opencode"],
    source:
      "https://github.com/anomalyco/opencode/blob/e7a34f09bfd9134dfade5a8ddb843f7030bc9a69/packages/tui/src/config/keybind.ts",
    texts: ["opencode/LICENSE"],
    files: ["src/keymap/keybind.ts"],
  },
]
