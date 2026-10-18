# Credits

efftui is MIT licensed. This page lists the code it adapts from other projects, whose license notices stay with that
code. It also lists the projects it credits as a courtesy, and where each theme palette comes from.

## Legal notices

Code adapted from another project keeps that project's copyright and license notice beside it.

| efftui file | Adapted from | License | Notice |
| --- | --- | --- | --- |
| `src/testing/effect-test.ts` | OpenCode, [`packages/ai/test/lib/effect.ts`](https://github.com/anomalyco/opencode/blob/e7a34f09bfd9134dfade5a8ddb843f7030bc9a69/packages/ai/test/lib/effect.ts) at `v2.0.24` (`e7a34f0`) | MIT, Copyright (c) 2025 opencode | The full MIT notice heads the file. A test helper; not in the npm package or the binary. |
| `src/keymap/keybind.ts`, the binding schema from `KeyStroke` to `BindingValue` | Modeled on OpenCode, [`packages/tui/src/config/keybind.ts`](https://github.com/anomalyco/opencode/blob/e7a34f09bfd9134dfade5a8ddb843f7030bc9a69/packages/tui/src/config/keybind.ts) at `v2.0.24` (`e7a34f0`) | MIT, Copyright (c) 2025 opencode | The full MIT notice heads the file. Part of the binary; each platform npm package and release archive carries OpenCode's notice in `THIRD-PARTY-NOTICES.txt`. |
| `tools/oxlint/anti-slop/` | [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) at `c44ef22` | MIT, Copyright (c) 2026 Dillon Mulroy | `LICENSE` and `UPSTREAM.md` in that directory. Development only. |
| `tools/oxlint/anti-slop/vendor/eslint-stylistic/` | [ESLint Stylistic](https://github.com/eslint-stylistic/eslint-stylistic) at `435c3ea` | MIT, Copyright OpenJS Foundation and other contributors; Copyright (c) 2023-PRESENT ESLint Stylistic contributors | `LICENSE` and `UPSTREAM.md` in that directory. Development only. |

OpenCode's license is the [`LICENSE`](https://github.com/anomalyco/opencode/blob/e7a34f09bfd9134dfade5a8ddb843f7030bc9a69/LICENSE)
file at the root of its repository.

## Courtesy credits

These projects informed efftui's design. Code adapted from any of them is listed under [Legal notices](#legal-notices).

- The [Effect Dev Tools VS Code extension](https://github.com/effect-ts/vscode-extension): efftui follows its
  surfaces and information architecture (Clients, Tracer, Metrics, Effect Context, Span Stack, Fibers and
  Breakpoints).
- [OpenCode](https://github.com/anomalyco/opencode), [hunk](https://github.com/modem-dev/hunk),
  [ghui](https://github.com/kitlangton/ghui), [t3code](https://github.com/pingdotgg/t3code),
  [executor](https://github.com/UsefulSoftwareCo/executor) and [rat-stack](https://github.com/joelhooks/rat-stack):
  reference designs for the app shell, the keymap and its leader menu, the Effect Atom wiring and the XState machines.
  The lint rule `efftui/no-manual-effect-run-in-tests` follows rules in rat-stack and t3code
  (`tools/oxlint/efftui/PROVENANCE.md`); it shares only the list of Effect's run functions with them.
- [Omarchy](https://github.com/basecamp/omarchy) and [aether.nvim](https://github.com/bjarneo/aether.nvim): `omarchy`
  reads an Omarchy theme's `colors.toml` with the fallbacks Omarchy's `omarchy-theme-color` uses, and derives its
  palette the way aether.nvim v3 does.

### Theme palettes

Each built-in theme takes its colours from the palette below, then adjusts any colour that reads below the contrast
[Themes](./themes.md) promises. Colour values are credited here as a courtesy and to record where they came from.

The comparison is mechanical: every one of a theme's colours in `src/theme/catalog.ts`, as written before that
adjustment, was looked up in the named file at the named revision. **13/13** means all 13 palette colours appear
there. A colour that does not appear is named; it is usually a blend or a shade the upstream derives at runtime. The
seven themes built from an Omarchy `colors.toml` list every key they read (17 or 18).

The Omarchy themes are the 22 that [Omarchy v4.0.4](https://github.com/basecamp/omarchy/tree/v4.0.4/themes)
(`c668141`) ships. Each takes the Neovim colourscheme that theme's `neovim.lua` names, or, without one, its
`colors.toml`.

| Theme | Upstream | File and revision | License, where declared | Match |
| --- | --- | --- | --- | --- |
| `catppuccin` | [catppuccin/nvim](https://github.com/catppuccin/nvim) | `lua/catppuccin/palettes/mocha.lua` @ `edefef7` | MIT, `LICENSE.md` | 12/13; not `selection` |
| `catppuccin-latte` | [catppuccin/nvim](https://github.com/catppuccin/nvim) | `lua/catppuccin/palettes/latte.lua` @ `edefef7` | MIT, `LICENSE.md` | 13/13 |
| `ethereal` | [Omarchy](https://github.com/basecamp/omarchy) | `themes/ethereal/colors.toml` @ `v4.0.4` | MIT, `LICENSE` | 18/18 |
| `everforest` | [neanias/everforest-nvim](https://github.com/neanias/everforest-nvim) | `lua/everforest/colours.lua` @ `a0e9edc`, medium background | MIT, `LICENSE` | 13/13 |
| `flexoki-light` | [kepano/flexoki-neovim](https://github.com/kepano/flexoki-neovim) | `lua/flexoki/palette.lua` @ `c3e2251` | MIT, `LICENSE` | 12/13; not `selection` |
| `github-dark` | [Primer Primitives](https://github.com/primer/primitives) | npm `@primer/primitives@7.12.0`, `dist/json/colors/dark.json` | MIT, `LICENSE` | 13/13 |
| `github-light` | [Primer Primitives](https://github.com/primer/primitives) | npm `@primer/primitives@7.12.0`, `dist/json/colors/light.json` | MIT, `LICENSE` | 12/13; not `selection` |
| `gruvbox` | [ellisonleao/gruvbox.nvim](https://github.com/ellisonleao/gruvbox.nvim) | `lua/gruvbox.lua` @ `154eb5f` | MIT, `LICENSE` | 13/13 |
| `hackerman` | [bjarneo/hackerman.nvim](https://github.com/bjarneo/hackerman.nvim) | `colors/hackerman.lua` @ `d7699ce` | None declared: no license file, header or README statement | 12/13; not `borderActive` |
| `jetbrains-darcula` | [JetBrains/intellij-community](https://github.com/JetBrains/intellij-community) | `platform/platform-resources/src/DefaultColorSchemesManager.xml` (the Darcula scheme) and `platform/platform-resources/src/themes/darcula.theme.json` @ `dea75ab` | Apache-2.0, as the build terms in `LICENSE.txt` state | 13/13 across both files |
| `kanagawa` | [rebelot/kanagawa.nvim](https://github.com/rebelot/kanagawa.nvim) | `lua/kanagawa/colors.lua` @ `bb85e4b` | MIT, `LICENSE` | 13/13 |
| `last-horizon` | [Omarchy](https://github.com/basecamp/omarchy) | `themes/last-horizon/colors.toml` @ `v4.0.4` | MIT, `LICENSE` | 17/17 |
| `lumon` | [omacom-io/lumon.nvim](https://github.com/omacom-io/lumon.nvim) | `lua/lumon/colors/init.lua` and `colors/lumon.vim` @ `f8ce952` | MIT, by header: `colors/lumon.vim` line 3 and `lua/lumon/init.lua` line 3 (Bjarne Øverli) | 11/13; not `borderActive`, `selection` |
| `lupine` | [Omarchy](https://github.com/basecamp/omarchy) | `themes/lupine/colors.toml` @ `v4.0.4` | MIT, `LICENSE` | 18/18 |
| `matte-black` | [tahayvr/matteblack.nvim](https://github.com/tahayvr/matteblack.nvim) | `lua/matteblack/colors.lua` @ `a8a039f` | MIT, `LICENSE` | 13/13 |
| `miasma` | [Omarchy](https://github.com/basecamp/omarchy) | `themes/miasma/colors.toml` @ `v4.0.4` | MIT, `LICENSE` | 18/18 |
| `nord` | [EdenEast/nightfox.nvim](https://github.com/EdenEast/nightfox.nvim) (nordfox) | `lua/nightfox/palette/nordfox.lua` @ `4dacd3f` | MIT, `LICENSE` | 13/13 |
| `opencode` | [OpenCode](https://github.com/anomalyco/opencode) | `packages/tui/src/theme/assets/opencode.json` @ `v2.0.24` (`e7a34f0`) | MIT, `LICENSE` | 13/13 |
| `osaka-jade` | [ribru17/bamboo.nvim](https://github.com/ribru17/bamboo.nvim) | `lua/bamboo/palette.lua` @ `1309bc8` | MIT, `LICENSE` | 13/13 |
| `retro-82` | [OldJobobo/retro-82.nvim](https://github.com/OldJobobo/retro-82.nvim) | `lua/retro82/palette.lua` @ `41b8c42` | CC0-1.0, `LICENSE` | 13/13 |
| `ristretto` | [Omarchy](https://github.com/basecamp/omarchy) | `themes/ristretto/colors.toml` @ `v4.0.4` | MIT, `LICENSE` | 18/18 |
| `rose-pine` | [rose-pine/neovim](https://github.com/rose-pine/neovim) (dawn) | `lua/rose-pine/palette.lua` @ `ff48305` | MIT, `LICENSE` | 12/13; not `selection` |
| `solitude` | [ficcdaf/ashen.nvim](https://github.com/ficcdaf/ashen.nvim) | `lua/ashen/variants/default/colors.lua` @ `bfb04bd` | MIT, `LICENSE` | 13/13 |
| `tokyo-night` | [folke/tokyonight.nvim](https://github.com/folke/tokyonight.nvim) (night) | `lua/tokyonight/colors/night.lua` and `storm.lua` @ `cdc07ac` | Apache-2.0, `LICENSE` | 11/13; not `border`, `selection` |
| `vantablack` | [Omarchy](https://github.com/basecamp/omarchy) | `themes/vantablack/colors.toml` @ `v4.0.4` | MIT, `LICENSE` | 18/18 |
| `vscode-dark-plus` | [microsoft/vscode](https://github.com/microsoft/vscode) | `extensions/theme-defaults/themes/dark_vs.json`, `dark_plus.json`, `dark_modern.json` and the workbench colour registries under `src/vs/platform/theme/common/colors/` and `src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts` @ `0656090` | MIT, `LICENSE.txt` | 12/13 across those files; not `border` |
| `white` | [Omarchy](https://github.com/basecamp/omarchy) | `themes/white/colors.toml` @ `v4.0.4` | MIT, `LICENSE` | 17/17 |

A revision is the upstream's default branch on 2026-10-17 unless a tag is named. A match shows that the colours
appear in that file at that revision; it does not show which earlier revision they were first taken from.
