<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/wordmark-dark.svg">
    <img alt="efftui" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/wordmark-light.svg" width="360">
  </picture>
</p>

<p align="center">A terminal UI for Effect Dev Tools.</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="https://github.com/mark-vella/efftui/blob/main/docs/README.md">Documentation</a> ·
  <a href="https://github.com/mark-vella/efftui/blob/main/docs/keys.md">Keys</a> ·
  <a href="https://github.com/mark-vella/efftui/blob/main/docs/themes.md">Themes</a>
</p>

<p align="center">
  <img alt="efftui moving through the Tracer views, Metrics and a paused debugger, in a different theme for each" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/hero.gif">
</p>

---

efftui listens on the same port as the [Effect Dev Tools](https://github.com/effect-ts/vscode-extension) VS Code
extension and speaks the Effect v4 `effect/devtools` protocol. Point an [Effect](https://effect.website) app at it and
its spans and metrics fill a keyboard-driven TUI. Attach it to a program started with `--inspect` and the Effect debug
views fill in when that program pauses.

- **Five views of every trace.** Tree, Operations, Heatmap, Waterfall and Flame over the same spans, with the selected
  span's timing ranked against every other span of its name.
- **Live metrics.** Counters, gauges, histograms, summaries and frequencies, as a tree and as charts with history.
- **An Effect-aware debugger.** At a pause, read the fiber's Effect Context, its Span Stack and every fiber seen;
  interrupt a fiber or open its source.
- **A scriptable session.** Clients, spans, metrics and the debugger are served as JSON over HTTP, so scripts and coding
  agents can drive the same session from the shell.
- **Keyboard first.** lazygit-style keys, a `ctrl+x` leader with discoverable menus, and `?` for every binding.
- **27 themes.** The 22 themes Omarchy v4.0.4 ships and five editor themes, each held to 4.5:1 contrast, previewed
  live with `ctrl+x t`.

efftui reads Effect v4 only. An Effect v3 app connects, but its first span fails to decode.

## Install

```sh
npm install -g @markvella/efftui
```

Prebuilt for macOS on Apple silicon and for glibc Linux on x64 and arm64. It needs Node 18 or later and no Bun. Release
archives, building from source and the command-line flags are in [Install](https://github.com/mark-vella/efftui/blob/main/docs/install.md).

## Quickstart

Run `efftui`. It starts a session on port 34437 and opens the TUI. Then give your app the DevTools layer:

```ts
import { BunRuntime } from "@effect/platform-bun"
import { Effect } from "effect"
import { DevTools } from "effect/devtools"

program.pipe(Effect.provide(DevTools.layer("ws://localhost:34437?name=my-app")), BunRuntime.runMain)
```

One layer streams every span and metric the program makes; `?name=` is what the Clients pane calls it. The client
connects once, when the layer starts, so start efftui first. To debug, run the program with `--inspect` and attach with
`ctrl+x d a`; [Debug a running program](https://github.com/mark-vella/efftui/blob/main/docs/debugging.md) walks through it.

On Bun with effect 4.2.2, a large burst of spans can stall the connection.
[Limitations](https://github.com/mark-vella/efftui/blob/main/docs/limitations.md) has a workaround.

## Themes

The 22 themes Omarchy v4.0.4 ships and five editor themes are built in. `ctrl+x t` previews each one as you move to it,
and the one you keep is the one the next run starts in. [Themes](https://github.com/mark-vella/efftui/blob/main/docs/themes.md) has the details.

<details>
<summary><b>21 dark themes</b></summary>
<br>

<table>
  <tr>
    <td align="center" width="33%"><img alt="Catppuccin" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/catppuccin.png"><br><sub>Catppuccin · <code>catppuccin</code></sub></td>
    <td align="center" width="33%"><img alt="Ethereal" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/ethereal.png"><br><sub>Ethereal · <code>ethereal</code></sub></td>
    <td align="center" width="33%"><img alt="Everforest" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/everforest.png"><br><sub>Everforest · <code>everforest</code></sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img alt="GitHub Dark" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/github-dark.png"><br><sub>GitHub Dark · <code>github-dark</code></sub></td>
    <td align="center" width="33%"><img alt="Gruvbox" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/gruvbox.png"><br><sub>Gruvbox · <code>gruvbox</code></sub></td>
    <td align="center" width="33%"><img alt="Hackerman" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/hackerman.png"><br><sub>Hackerman · <code>hackerman</code></sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img alt="JetBrains Darcula" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/jetbrains-darcula.png"><br><sub>JetBrains Darcula · <code>jetbrains-darcula</code></sub></td>
    <td align="center" width="33%"><img alt="Kanagawa" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/kanagawa.png"><br><sub>Kanagawa · <code>kanagawa</code></sub></td>
    <td align="center" width="33%"><img alt="Last Horizon" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/last-horizon.png"><br><sub>Last Horizon · <code>last-horizon</code></sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img alt="Lumon" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/lumon.png"><br><sub>Lumon · <code>lumon</code></sub></td>
    <td align="center" width="33%"><img alt="Matte Black" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/matte-black.png"><br><sub>Matte Black · <code>matte-black</code></sub></td>
    <td align="center" width="33%"><img alt="Miasma" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/miasma.png"><br><sub>Miasma · <code>miasma</code></sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img alt="Nord" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/nord.png"><br><sub>Nord · <code>nord</code></sub></td>
    <td align="center" width="33%"><img alt="opencode" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/opencode.png"><br><sub>opencode · <code>opencode</code></sub></td>
    <td align="center" width="33%"><img alt="Osaka Jade" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/osaka-jade.png"><br><sub>Osaka Jade · <code>osaka-jade</code></sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img alt="Retro 82" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/retro-82.png"><br><sub>Retro 82 · <code>retro-82</code></sub></td>
    <td align="center" width="33%"><img alt="Ristretto" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/ristretto.png"><br><sub>Ristretto · <code>ristretto</code></sub></td>
    <td align="center" width="33%"><img alt="Solitude" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/solitude.png"><br><sub>Solitude · <code>solitude</code></sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img alt="Tokyo Night" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/tokyo-night.png"><br><sub>Tokyo Night · <code>tokyo-night</code></sub></td>
    <td align="center" width="33%"><img alt="Vantablack" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/vantablack.png"><br><sub>Vantablack · <code>vantablack</code></sub></td>
    <td align="center" width="33%"><img alt="VS Code Dark+" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/vscode-dark-plus.png"><br><sub>VS Code Dark+ · <code>vscode-dark-plus</code></sub></td>
  </tr>
</table>

</details>

<details>
<summary><b>6 light themes</b></summary>
<br>

<table>
  <tr>
    <td align="center" width="33%"><img alt="Catppuccin Latte" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/catppuccin-latte.png"><br><sub>Catppuccin Latte · <code>catppuccin-latte</code></sub></td>
    <td align="center" width="33%"><img alt="Flexoki Light" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/flexoki-light.png"><br><sub>Flexoki Light · <code>flexoki-light</code></sub></td>
    <td align="center" width="33%"><img alt="GitHub Light" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/github-light.png"><br><sub>GitHub Light · <code>github-light</code></sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img alt="Lupine" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/lupine.png"><br><sub>Lupine · <code>lupine</code></sub></td>
    <td align="center" width="33%"><img alt="Rose Pine" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/rose-pine.png"><br><sub>Rose Pine · <code>rose-pine</code></sub></td>
    <td align="center" width="33%"><img alt="White" src="https://raw.githubusercontent.com/mark-vella/efftui/main/docs/assets/themes/white.png"><br><sub>White · <code>white</code></sub></td>
  </tr>
</table>

</details>

## Documentation

- [Install](https://github.com/mark-vella/efftui/blob/main/docs/install.md) — npm, release archives, building from source and the command-line flags
- [Connect an Effect v4 app](https://github.com/mark-vella/efftui/blob/main/docs/connect.md) — the DevTools layer, ingestion and the demo apps
- [Debug a running program](https://github.com/mark-vella/efftui/blob/main/docs/debugging.md) — attach to an inspector and read the debug sections
- [Drive the session from the shell](https://github.com/mark-vella/efftui/blob/main/docs/session-cli.md) — the agent CLI, session lifecycle and HTTP API
- [Configuration](https://github.com/mark-vella/efftui/blob/main/docs/configuration.md) — the config file, keybinds, logs and exports
- [Themes](https://github.com/mark-vella/efftui/blob/main/docs/themes.md) — the built-in themes and Omarchy integration
- [Keys](https://github.com/mark-vella/efftui/blob/main/docs/keys.md) — the default bindings, the views and the layout rules
- [Limitations](https://github.com/mark-vella/efftui/blob/main/docs/limitations.md) — protocol, performance and inspector limits
- [Credits](https://github.com/mark-vella/efftui/blob/main/docs/credits.md) — adapted code and its license notices, and where the theme palettes come from

## Built with

- [Effect](https://effect.website) v4 — services, schemas, streams and concurrency.
- [XState](https://stately.ai/docs) 6 with `@xstate/effect` — one machine per screen, pane and flow.
- [React](https://react.dev) 19 on [OpenTUI](https://github.com/anomalyco/opentui) — the renderer, components and keymap.

## Acknowledgements

efftui is my take on a terminal interface for Effect Dev Tools. It is built on the
[Effect Dev Tools VS Code extension](https://github.com/effect-ts/vscode-extension), which inspired it and whose
surfaces and information architecture it follows.

Other tools in the same space:

- [effect-devtui](https://github.com/DanielFGray/effect-devtui), a terminal UI focused on observability, layer
  analysis and an MCP server.
- [effect-inspect](https://github.com/julia-script/effect-inspect), a live flame chart of an Effect program in the
  browser.

[Credits](https://github.com/mark-vella/efftui/blob/main/docs/credits.md) lists the code efftui adapts, with the license notices that come with it, and the
upstream palette and license of every built-in theme.

## Development

```sh
bun install
bun run typecheck && bun run lint && bun run fmt:check && bun run test
```

`AGENTS.md` holds the rules for contributors and agents. `bun run readme all` redraws the wordmark and re-records the
recording and theme previews above. It needs `chromium`, `ffmpeg` with libx264, ImageMagick's `magick` and the
CaskaydiaMono Nerd Font; [README images](https://github.com/mark-vella/efftui/blob/main/docs/install.md#readme-images) has the details.

## License

[MIT](https://github.com/mark-vella/efftui/blob/main/LICENSE)
