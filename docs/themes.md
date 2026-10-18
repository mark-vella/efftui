# Themes

27 themes are built in: the 22 that [Omarchy v4.0.4](https://github.com/basecamp/omarchy/tree/v4.0.4/themes) ships,
and five editor themes.

- Omarchy: `catppuccin`, `catppuccin-latte`, `ethereal`, `everforest`, `flexoki-light`, `gruvbox`, `hackerman`,
  `kanagawa`, `last-horizon`, `lumon`, `lupine`, `matte-black`, `miasma`, `nord`, `osaka-jade`, `retro-82`,
  `ristretto`, `rose-pine`, `solitude`, `tokyo-night`, `vantablack`, `white`.
- Editors: `vscode-dark-plus`, `jetbrains-darcula`, `opencode`, `github-dark`, `github-light`.

An Omarchy theme takes the colours of the Neovim colourscheme Omarchy sets for it, or of aether.nvim for a theme
without one. Every text colour reads at 4.5:1 or more on the background, the panel and the selection: a colour of the
upstream scheme that reads less is darkened (light themes) or lightened (dark themes) until it does. The same way,
the selection stands out at 1.25:1 or more from the background, and pane borders at 1.5:1 or more from the background
and the panel.

`omarchy` follows the theme Omarchy currently shows (`~/.local/state/omarchy/current`), and repaints when Omarchy
switches theme. On a machine running Omarchy the picker lists it first, as "Omarchy (<current theme>)". A theme with one
of the 22 Omarchy ids above takes its built-in colours. Any other theme, whether one Omarchy added after v4.0.4 (such as
`starship`) or one of your own, takes its colours from its `colors.toml` the way aether.nvim does, made as legible as
its colours allow. Without Omarchy, `omarchy` paints `tokyo-night`.

[Credits](./credits.md) names the upstream palette of every built-in theme, with its license and how closely the
colours match.

## Gallery

Every built-in theme on the same Waterfall.

<details>
<summary>Catppuccin · <code>catppuccin</code></summary>
<br>

<img alt="Catppuccin" src="./assets/themes/catppuccin.png">

</details>

<details>
<summary>Catppuccin Latte · <code>catppuccin-latte</code></summary>
<br>

<img alt="Catppuccin Latte" src="./assets/themes/catppuccin-latte.png">

</details>

<details>
<summary>Ethereal · <code>ethereal</code></summary>
<br>

<img alt="Ethereal" src="./assets/themes/ethereal.png">

</details>

<details>
<summary>Everforest · <code>everforest</code></summary>
<br>

<img alt="Everforest" src="./assets/themes/everforest.png">

</details>

<details>
<summary>Flexoki Light · <code>flexoki-light</code></summary>
<br>

<img alt="Flexoki Light" src="./assets/themes/flexoki-light.png">

</details>

<details>
<summary>GitHub Dark · <code>github-dark</code></summary>
<br>

<img alt="GitHub Dark" src="./assets/themes/github-dark.png">

</details>

<details>
<summary>GitHub Light · <code>github-light</code></summary>
<br>

<img alt="GitHub Light" src="./assets/themes/github-light.png">

</details>

<details>
<summary>Gruvbox · <code>gruvbox</code></summary>
<br>

<img alt="Gruvbox" src="./assets/themes/gruvbox.png">

</details>

<details>
<summary>Hackerman · <code>hackerman</code></summary>
<br>

<img alt="Hackerman" src="./assets/themes/hackerman.png">

</details>

<details>
<summary>JetBrains Darcula · <code>jetbrains-darcula</code></summary>
<br>

<img alt="JetBrains Darcula" src="./assets/themes/jetbrains-darcula.png">

</details>

<details>
<summary>Kanagawa · <code>kanagawa</code></summary>
<br>

<img alt="Kanagawa" src="./assets/themes/kanagawa.png">

</details>

<details>
<summary>Last Horizon · <code>last-horizon</code></summary>
<br>

<img alt="Last Horizon" src="./assets/themes/last-horizon.png">

</details>

<details>
<summary>Lumon · <code>lumon</code></summary>
<br>

<img alt="Lumon" src="./assets/themes/lumon.png">

</details>

<details>
<summary>Lupine · <code>lupine</code></summary>
<br>

<img alt="Lupine" src="./assets/themes/lupine.png">

</details>

<details>
<summary>Matte Black · <code>matte-black</code></summary>
<br>

<img alt="Matte Black" src="./assets/themes/matte-black.png">

</details>

<details>
<summary>Miasma · <code>miasma</code></summary>
<br>

<img alt="Miasma" src="./assets/themes/miasma.png">

</details>

<details>
<summary>Nord · <code>nord</code></summary>
<br>

<img alt="Nord" src="./assets/themes/nord.png">

</details>

<details>
<summary>opencode · <code>opencode</code></summary>
<br>

<img alt="opencode" src="./assets/themes/opencode.png">

</details>

<details>
<summary>Osaka Jade · <code>osaka-jade</code></summary>
<br>

<img alt="Osaka Jade" src="./assets/themes/osaka-jade.png">

</details>

<details>
<summary>Retro 82 · <code>retro-82</code></summary>
<br>

<img alt="Retro 82" src="./assets/themes/retro-82.png">

</details>

<details>
<summary>Ristretto · <code>ristretto</code></summary>
<br>

<img alt="Ristretto" src="./assets/themes/ristretto.png">

</details>

<details>
<summary>Rose Pine · <code>rose-pine</code></summary>
<br>

<img alt="Rose Pine" src="./assets/themes/rose-pine.png">

</details>

<details>
<summary>Solitude · <code>solitude</code></summary>
<br>

<img alt="Solitude" src="./assets/themes/solitude.png">

</details>

<details>
<summary>Tokyo Night · <code>tokyo-night</code></summary>
<br>

<img alt="Tokyo Night" src="./assets/themes/tokyo-night.png">

</details>

<details>
<summary>Vantablack · <code>vantablack</code></summary>
<br>

<img alt="Vantablack" src="./assets/themes/vantablack.png">

</details>

<details>
<summary>VS Code Dark+ · <code>vscode-dark-plus</code></summary>
<br>

<img alt="VS Code Dark+" src="./assets/themes/vscode-dark-plus.png">

</details>

<details>
<summary>White · <code>white</code></summary>
<br>

<img alt="White" src="./assets/themes/white.png">

</details>
