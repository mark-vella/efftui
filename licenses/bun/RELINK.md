# Relinking efftui

The `efftui` executable is a Bun executable with efftui's JavaScript bundle appended. Relinking means building that
bundle again and appending it to a Bun executable you choose: an official one, a different version, or one you built
from a modified JavaScriptCore. Procedure A does the relink. Procedure B rebuilds Bun 1.5.0 with a modified WebKit and
then uses A. Procedure A was tested with Bun 1.5.0. Procedure B was last run in full with Bun 1.4.2.

## A. Put efftui on any Bun executable

You need `git`, Bun 1.5.0 to run the compiler, and the Bun executable to build onto. It must suit the machine that will
run the result (operating system, CPU and C library).

```sh
git clone https://github.com/mark-vella/efftui.git
cd efftui
git checkout v<version>                  # the version `efftui --version` prints
bun install --frozen-lockfile
bun build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv \
  --compile-executable-path=/path/to/bun --outfile ../efftui-relinked src/index.tsx

../efftui-relinked --version
BUN_BE_BUN=1 ../efftui-relinked --revision   # the runtime inside it
../efftui-relinked doctor
```

These are the release build's flags, minus `--target`, which `--compile-executable-path` replaces. With `--target` and
no `--compile-executable-path`, Bun takes the official executable for the target (`@oven/bun-<target>` from npm, at
the same version as the compiler).

### Tested

On 2026-12-24, on an x86_64 Arch Linux host, from a checkout of the efftui source that moved to Bun 1.5.0 (no release
tag existed yet), with `HOME`, `XDG_CONFIG_HOME` and `XDG_STATE_HOME` pointed at a throwaway directory and Bun 1.5.0 as
the compiler:

| Base executable | `BUN_BE_BUN=1 efftui --revision` | `--version`, `doctor` | Note |
| --- | --- | --- | --- |
| Official `bun-linux-x64-baseline` 1.5.0 | `1.5.0+9749a871a` | pass | `.text` section byte-identical to the official executable's (sha256 `92f05cdb...`) |
| Bun 1.4.4 | `1.4.4+38afee6c8` | pass | the substituted runtime is the one that runs |
| Bun 1.4.3 | `1.4.3+c6da4a4d3` | pass | the same |
| Bun 1.4.2 | `1.4.2+744846f84` | pass | the same |

On 2026-10-17, with Bun 1.4.2 as the compiler, a Bun 1.4.2 rebuilt by procedure B (`1.4.2-canary.1+744846f84`) also
passed, inside the toolchain image.

## B. Rebuild Bun 1.5.0 with a modified WebKit, then relink

You need an x86_64 Linux host with Docker, `git`, about 13 GB of free disk, and enough memory for a C++ build (the
tested run allowed 24 GB). `rebuild/build.sh` takes two directories, for the Bun and WebKit checkouts, and any number
of patch files for WebKit:

```sh
rebuild/build.sh ~/src/bun ~/src/WebKit my-change.patch
```

It:

1. Clones or reuses each checkout and checks out the pinned commits (Bun `9749a871`, WebKit `98ba5155`), refusing to
   continue if `HEAD` is anything else.
2. Applies each patch to the WebKit checkout, skipping a patch that is already applied. Edits you made in the WebKit
   checkout yourself are kept.
3. Builds the toolchain image `efftui-bun-rebuild:1.5.0` from `rebuild/Dockerfile` if it does not exist: Ubuntu 24.04
   pinned by digest; LLVM 23 from apt.llvm.org; CMake 3.30.5, Node 26.12.1, Bun 1.5.0 and rustup 1.29.1, each checked
   against its published sha256; Rust `nightly-2026-11-14`. LLVM is the one input not pinned to an exact build; the
   image built on 2026-12-24 resolved 23.1.8 (`1:23.1.8~++20261215074230+8bd1f7f0e771-1~exp1~20261215074251.108`).
4. Runs Bun's own local-WebKit build in the image: `bun sync-webkit-source`, `bun install --frozen-lockfile` and
   `bun run build:release:local`, then prints the new runtime's revision. Files the container wrote are handed back to
   your user.

The result is `~/src/bun/build/release-local/bun`. Pass it to procedure A as `--compile-executable-path`. Run the
script again after changing WebKit; the build reuses its previous output. Set `EFFTUI_DOCKER_RUN_ARGS` to pass options
such as `--cpuset-cpus 0-11 --memory 24g` to `docker run`.

`rebuild/jsc-marker.patch` is a one-line change to JavaScriptCore that makes `String(Object)` print
`function Object() { [native code; relinked JSC] }` instead of `function Object() { [native code] }`, so you can see
that the relinked executable runs your JavaScriptCore:

```sh
BUN_BE_BUN=1 ./efftui-relinked -e 'console.log(String(Object))'
```

### ICU

Bun's local-WebKit build on Linux links the build system's ICU shared libraries instead of bundling ICU. The rebuilt
runtime therefore needs Ubuntu 24.04's ICU 74 (`libicuuc.so.74`, `libicui18n.so.74`, `libicudata.so.74`) at run time.
The official executables carry ICU 79.1's data and Bun's own port of its code, and need no ICU on the host. Run the relinked efftui inside the
toolchain image:

```sh
docker run --rm -v "$PWD/efftui-relinked:/usr/local/bin/efftui:ro" efftui-bun-rebuild:1.5.0 efftui doctor
```

or on a host that provides the same ICU 74 libraries, such as Ubuntu 24.04 with `libicu74` installed.

### Tested

With Bun 1.5.0, only the toolchain image has been built (on 2026-12-24, x86_64). The rebuild itself has not been run at
the 1.5.0 pins. These results are for Bun 1.4.2.

On 2026-10-17, on an x86_64 Arch Linux host (16 cores, 30 GB RAM), with the committed files, starting from empty
checkout directories and a toolchain image built with `docker build --no-cache` (2 min 29 s):

| Step | Result |
| --- | --- |
| `EFFTUI_DOCKER_RUN_ARGS='--cpuset-cpus 0-11 --memory 24g' rebuild/build.sh bun WebKit rebuild/jsc-marker.patch` | exit 0 in 15 min 19 s, including fetching and checking out both repositories; revision `1.4.2-canary.1+744846f84` |
| The same command again | exit 0 in 1 min 58 s; patch reported as already applied; WebKit had no work to do |
| Disk used | 4.2 GB Bun checkout and build, 8.2 GB WebKit checkout and build |
| `ldd build/release-local/bun` on the host | `libicui18n.so.74` and `libicuuc.so.74` not found |
| Procedure A onto the rebuilt runtime | compiled; on the host the result stops with `libicui18n.so.74: cannot open shared object file` |
| The result in the toolchain image: `--version`, `doctor` | pass |
| The result in the toolchain image: `BUN_BE_BUN=1 efftui --revision` | `1.4.2-canary.1+744846f84` |
| The result in the toolchain image: `String(Object)` | `function Object() { [native code; relinked JSC] }` |
| efftui on the official runtime, same image: `String(Object)` | `function Object() { [native code] }` |

The Dockerfile was later pinned (base image digest; CMake, Node.js and rustup checksums) and rebuilt with
`docker build --no-cache` in 3 min 9 s. Every checksum passed, and the new image has the same installed packages and
versions, the same `cmake`, `node` and `bun` binaries by sha256, and the same rustup 1.29.1, Rust toolchain and LLVM
21.1.8 as the image the build above ran in, so the build was not repeated.

### Not tested

- `rebuild/build.sh` at the Bun 1.5.0 pins. `rebuild/jsc-marker.patch` applies to WebKit's source there (`patch --dry-run`),
  but nothing was compiled.
- linux-arm64. The Dockerfile has an arm64 branch, but no build has run on arm64.
- darwin-arm64. There is no recipe; Bun's macOS build needs Xcode and links the system ICU.
- An LTO build. Official Linux releases use the LTO WebKit build; `build:release:local` builds without LTO, so the
  rebuilt runtime is not byte-identical to the official one and reports a `-canary.1` revision.
- Running the relinked executable outside the toolchain image, or with ICU libraries copied out of it.
