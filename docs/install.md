# Install

```sh
npm install -g @markvella/efftui
efftui
```

Prebuilt for macOS on Apple silicon and for glibc Linux on x64 and arm64. npm installs the binary for your platform
beside a small Node launcher, so it needs Node 18 or later and no Bun. Each GitHub release also has the bare binary
as `efftui-<platform>.tar.gz`, with a `SHA256SUMS` file.

## Usage

```sh
efftui             # start the TUI on the session on its port, starting that session when none runs
efftui --port <port>    # the same, on this DevTools port instead of server.port (default 34437)
efftui --adopt     # allow TUI writes to the session even if another directory started it
efftui --session <port> # show and adopt the session on this DevTools port
efftui --embedded  # start the TUI with the session inside it, ending when the TUI quits
efftui serve       # run a session with no terminal until it is stopped
efftui serve --port <port> --agent-control # the same, on this port, with agent debugger control on from the start
efftui --version   # print the version (also -v)
efftui --help      # list commands and flags (also -h)
efftui doctor      # print the version and platform, and check the native renderer loads
efftui info        # read the running session as JSON; see Drive the session from the shell
```

`doctor` exits non-zero when the OpenTUI native library cannot load. Unknown arguments print help and exit 1.

Every command also takes the flags of Effect's command-line library: `--log-level <level>` (`all`, `trace`, `debug`,
`info`, `warn`, `warning`, `error`, `fatal` or `none`), `--completions <bash|zsh|fish|sh>` to print a shell completion
script, and `--wizard` to build a command interactively. The agent commands (`url`, `info`, `session`, `clients`,
`spans`, `metrics`, `polling`, `export`, `events` and `debugger`) and their flags are in
[Drive the session from the shell](./session-cli.md).

## From source

Requires [Bun](https://bun.sh) 1.4.2.

```sh
bun install
bun run start
```

Pass arguments through the script: `bun run start -- doctor`.

### README images

`bun run readme all` redraws the README's wordmark, `docs/assets/hero.gif` and `docs/assets/themes/*.png` from the real
app; `bun run readme wordmark`, `hero` and `themes` redraw one of them. Run it from the repository root as a normal
user. Chromium does not start as root with its sandbox on, and the recorder does not turn the sandbox off. The wordmark
needs nothing beyond Bun. The hero and the theme stills need:

- `chromium` on `PATH`, under that exact name, which they run headless, so no display server is needed. They do not
  look for `google-chrome`, `chromium-browser` or a macOS app bundle.
- `ffmpeg` on `PATH`, built with the `libx264` encoder, for the hero.
- ImageMagick 7's `magick` on `PATH`, for the theme stills.
- The CaskaydiaMono Nerd Font installed where Chromium finds it, as `CaskaydiaMono Nerd Font Mono` or
  `CaskaydiaMono NFM`. Without it the frames fall back to Chromium's default monospace font with no error.
- `bun` on `PATH`: both run the demo app `src/demo/showcase.ts` with it, and the hero also runs `src/demo/debuggee.ts`.
- Free loopback ports: `34581` for the app's DevTools server and, for the hero, `34582` for the debuggee's inspector.
  `--port <port>` moves them to that port and the one after it.

Each program is found on `PATH` only, with no environment variable to point at another one.
