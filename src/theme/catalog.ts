import { Schema } from "effect"

import { legible } from "./legible.ts"
import { fromOmarchyColors, OmarchyColors } from "./omarchy.ts"
import { Theme } from "./palette.ts"

export const BuiltInThemeId = Schema.Literals([
  "catppuccin",
  "catppuccin-latte",
  "ethereal",
  "everforest",
  "flexoki-light",
  "github-dark",
  "github-light",
  "gruvbox",
  "hackerman",
  "jetbrains-darcula",
  "kanagawa",
  "last-horizon",
  "lumon",
  "lupine",
  "matte-black",
  "miasma",
  "nord",
  "opencode",
  "osaka-jade",
  "retro-82",
  "ristretto",
  "rose-pine",
  "solitude",
  "tokyo-night",
  "vantablack",
  "vscode-dark-plus",
  "white"
])

export type BuiltInThemeId = typeof BuiltInThemeId.Type

/** The themes Omarchy ships under the same id. */
export const OmarchyThemeId = BuiltInThemeId.pick([
  "catppuccin",
  "catppuccin-latte",
  "ethereal",
  "everforest",
  "flexoki-light",
  "gruvbox",
  "hackerman",
  "kanagawa",
  "last-horizon",
  "lumon",
  "lupine",
  "matte-black",
  "miasma",
  "nord",
  "osaka-jade",
  "retro-82",
  "ristretto",
  "rose-pine",
  "solitude",
  "tokyo-night",
  "vantablack",
  "white"
])

/** A built-in theme, or `omarchy`: the theme Omarchy currently shows. */
export const ThemeId = Schema.Literals([...BuiltInThemeId.literals, "omarchy"])

export type ThemeId = typeof ThemeId.Type

export const defaultThemeId: BuiltInThemeId = "tokyo-night"

export type BuiltInTheme = {
  readonly title: string
  readonly palette: Theme
}

const upstream = (title: string, palette: typeof Theme.Encoded): BuiltInTheme => ({
  title,
  palette: legible(Schema.decodeSync(Theme)(palette))
})

const fromOmarchy = (title: string, colors: typeof OmarchyColors.Encoded): BuiltInTheme => ({
  title,
  palette: fromOmarchyColors(Schema.decodeSync(OmarchyColors)(colors))
})

/** Every theme the app ships, with its upstream colours made {@link legible}. */
export const builtInThemes = {
  catppuccin: upstream("Catppuccin", {
    background: "#1e1e2e",
    backgroundPanel: "#181825",
    selection: "#2a2b3c",
    text: "#cdd6f4",
    textMuted: "#9399b2",
    border: "#11111b",
    borderActive: "#89b4fa",
    primary: "#89b4fa",
    accent: "#fab387",
    info: "#89dceb",
    success: "#a6e3a1",
    warning: "#f9e2af",
    error: "#f38ba8"
  }),

  "catppuccin-latte": upstream("Catppuccin Latte", {
    background: "#eff1f5",
    backgroundPanel: "#e6e9ef",
    selection: "#ccd0da",
    text: "#4c4f69",
    textMuted: "#5c5f77",
    border: "#dce0e8",
    borderActive: "#1e66f5",
    primary: "#1e66f5",
    accent: "#fe640b",
    info: "#209fb5",
    success: "#40a02b",
    warning: "#df8e1d",
    error: "#d20f39"
  }),

  ethereal: fromOmarchy("Ethereal", {
    background: "#060B1E",
    dark_background: "#040816",
    lighter_background: "#131a3a",
    foreground: "#ffcead",
    dark_foreground: "#6d7db6",
    light_foreground: "#c9b8a6",
    muted: "#6d7db6",
    selection: "#252e56",
    accent: "#7d82d9",
    red: "#ED5B5A",
    green: "#92a593",
    yellow: "#E9BB4F",
    orange: "#eb8b54",
    blue: "#7d82d9",
    bright_red: "#faaaa9",
    bright_green: "#c4cfc4",
    bright_yellow: "#f7dc9c",
    bright_blue: "#c2c4f0"
  }),

  everforest: upstream("Everforest", {
    background: "#2d353b",
    backgroundPanel: "#232a2e",
    selection: "#343f44",
    text: "#d3c6aa",
    textMuted: "#9da9a0",
    border: "#4f585e",
    borderActive: "#a7c080",
    primary: "#a7c080",
    accent: "#d699b6",
    info: "#7fbbb3",
    success: "#a7c080",
    warning: "#dbbc7f",
    error: "#e67e80"
  }),

  "flexoki-light": upstream("Flexoki Light", {
    background: "#fffcf0",
    backgroundPanel: "#e6e4d9",
    selection: "#efece1",
    text: "#100f0f",
    textMuted: "#6f6e69",
    border: "#f2f0e5",
    borderActive: "#205ea6",
    primary: "#bc5215",
    accent: "#5e409d",
    info: "#24837b",
    success: "#66800b",
    warning: "#ad8301",
    error: "#af3029"
  }),

  "github-dark": upstream("GitHub Dark", {
    background: "#0d1117",
    backgroundPanel: "#161b22",
    selection: "#21262d",
    text: "#e6edf3",
    textMuted: "#7d8590",
    border: "#30363d",
    borderActive: "#2f81f7",
    primary: "#2f81f7",
    accent: "#f78166",
    info: "#58a6ff",
    success: "#3fb950",
    warning: "#d29922",
    error: "#f85149"
  }),

  "github-light": upstream("GitHub Light", {
    background: "#ffffff",
    backgroundPanel: "#f6f8fa",
    selection: "#eff1f3",
    text: "#1f2328",
    textMuted: "#656d76",
    border: "#d0d7de",
    borderActive: "#0969da",
    primary: "#0969da",
    accent: "#bc4c00",
    info: "#0969da",
    success: "#1a7f37",
    warning: "#9a6700",
    error: "#cf222e"
  }),

  gruvbox: upstream("Gruvbox", {
    background: "#282828",
    backgroundPanel: "#282828",
    selection: "#3c3836",
    text: "#ebdbb2",
    textMuted: "#bdae93",
    border: "#665c54",
    borderActive: "#ebdbb2",
    primary: "#b8bb26",
    accent: "#fe8019",
    info: "#83a598",
    success: "#b8bb26",
    warning: "#fabd2f",
    error: "#fb4934"
  }),

  hackerman: upstream("Hackerman", {
    background: "#0b0c16",
    backgroundPanel: "#080911",
    selection: "#1a1d2b",
    text: "#ddf7ff",
    textMuted: "#85e1fb",
    border: "#6a6e95",
    borderActive: "#4da2ae",
    primary: "#5ec8d4",
    accent: "#85ff9d",
    info: "#5ec8d4",
    success: "#4fe88f",
    warning: "#7cf8d4",
    error: "#7cff9b"
  }),

  "jetbrains-darcula": upstream("JetBrains Darcula", {
    background: "#2b2b2b",
    backgroundPanel: "#3c3f41",
    selection: "#214283",
    text: "#a9b7c6",
    textMuted: "#a4a3a3",
    border: "#515151",
    borderActive: "#1fb0ff",
    primary: "#1fb0ff",
    accent: "#cc7832",
    info: "#1fb0ff",
    success: "#4fc414",
    warning: "#e5bf00",
    error: "#ff6b68"
  }),

  kanagawa: upstream("Kanagawa", {
    background: "#1f1f28",
    backgroundPanel: "#16161d",
    selection: "#2a2a37",
    text: "#dcd7ba",
    textMuted: "#c8c093",
    border: "#16161d",
    borderActive: "#7e9cd8",
    primary: "#7e9cd8",
    accent: "#d27e99",
    info: "#7fb4ca",
    success: "#98bb6c",
    warning: "#ff9e3b",
    error: "#ff5d62"
  }),

  "last-horizon": fromOmarchy("Last Horizon", {
    background: "#0c0b0c",
    dark_background: "#090809",
    lighter_background: "#0c0b0c",
    foreground: "#FAFCFB",
    dark_foreground: "#584e51",
    light_foreground: "#cfd3cd",
    muted: "#584e51",
    selection: "#584e51",
    accent: "#b59790",
    red: "#c38b7b",
    green: "#87a9b0",
    yellow: "#6B5E73",
    blue: "#b59790",
    bright_red: "#c38b7b",
    bright_green: "#87a9b0",
    bright_yellow: "#6B5E73",
    bright_blue: "#b59790"
  }),

  lumon: upstream("Lumon", {
    background: "#1b2d40",
    backgroundPanel: "#16242d",
    selection: "#253b4f",
    text: "#c7d2de",
    textMuted: "#8fb9dc",
    border: "#355066",
    borderActive: "#7aa8c6",
    primary: "#9fcfe9",
    accent: "#8fb9dc",
    info: "#92c7e7",
    success: "#79abd2",
    warning: "#86b6da",
    error: "#6e9fca"
  }),

  lupine: fromOmarchy("Lupine", {
    background: "#fafafa",
    dark_background: "#ececec",
    lighter_background: "#f5f5f5",
    foreground: "#212121",
    dark_foreground: "#757575",
    light_foreground: "#424242",
    muted: "#9e9e9e",
    selection: "#d0d0d0",
    accent: "#3264eb",
    red: "#c900c4",
    green: "#4a2fd0",
    yellow: "#026fde",
    orange: "#026fde",
    blue: "#3264eb",
    bright_red: "#f930fb",
    bright_green: "#9f85e0",
    bright_yellow: "#358fff",
    bright_blue: "#5482ff"
  }),

  "matte-black": upstream("Matte Black", {
    background: "#121212",
    backgroundPanel: "#212121",
    selection: "#333333",
    text: "#eaeaea",
    textMuted: "#bebebe",
    border: "#333333",
    borderActive: "#f59e0b",
    primary: "#f87171",
    accent: "#efbf04",
    info: "#efbf04",
    success: "#10b981",
    warning: "#f59e0b",
    error: "#f87171"
  }),

  miasma: fromOmarchy("Miasma", {
    background: "#222222",
    dark_background: "#191919",
    lighter_background: "#2c2c2c",
    foreground: "#c2c2b0",
    dark_foreground: "#555555",
    light_foreground: "#8a8a7e",
    muted: "#666666",
    selection: "#383838",
    accent: "#78824b",
    red: "#685742",
    green: "#5f875f",
    yellow: "#b36d43",
    orange: "#8d6242",
    blue: "#78824b",
    bright_red: "#685742",
    bright_green: "#5f875f",
    bright_yellow: "#b36d43",
    bright_blue: "#78824b"
  }),

  nord: upstream("Nord", {
    background: "#2e3440",
    backgroundPanel: "#232831",
    selection: "#3e4a5b",
    text: "#cdcecf",
    textMuted: "#abb1bb",
    border: "#232831",
    borderActive: "#8cafd2",
    primary: "#8cafd2",
    accent: "#d89079",
    info: "#8cafd2",
    success: "#b1d196",
    warning: "#ebcb8b",
    error: "#d06f79"
  }),

  opencode: upstream("opencode", {
    background: "#0a0a0a",
    backgroundPanel: "#141414",
    selection: "#1e1e1e",
    text: "#eeeeee",
    textMuted: "#808080",
    border: "#484848",
    borderActive: "#fab283",
    primary: "#fab283",
    accent: "#9d7cd8",
    info: "#56b6c2",
    success: "#7fd88f",
    warning: "#f5a742",
    error: "#e06c75"
  }),

  "osaka-jade": upstream("Osaka Jade", {
    background: "#252623",
    backgroundPanel: "#2f312c",
    selection: "#3a3d37",
    text: "#f1e9d2",
    textMuted: "#838781",
    border: "#3a3d37",
    borderActive: "#aaaaff",
    primary: "#68aee8",
    accent: "#ff9966",
    info: "#70c2be",
    success: "#8fb573",
    warning: "#dbb651",
    error: "#f08080"
  }),

  "retro-82": upstream("Retro 82", {
    background: "#00172e",
    backgroundPanel: "#01204e",
    selection: "#0a3a45",
    text: "#a7c9c6",
    textMuted: "#5f8f96",
    border: "#2a6a73",
    borderActive: "#faa968",
    primary: "#faa968",
    accent: "#ff8a6b",
    info: "#39b5d4",
    success: "#63c6be",
    warning: "#ffbe7a",
    error: "#ff6b3d"
  }),

  ristretto: fromOmarchy("Ristretto", {
    background: "#2c2525",
    dark_background: "#211b1b",
    lighter_background: "#3d2f2a",
    foreground: "#e6d9db",
    dark_foreground: "#72696a",
    light_foreground: "#c3b7b8",
    muted: "#72696a",
    selection: "#403e41",
    accent: "#f38d70",
    red: "#fd6883",
    green: "#adda78",
    yellow: "#f9cc6c",
    orange: "#fb9a77",
    blue: "#f38d70",
    bright_red: "#ff8297",
    bright_green: "#c8e292",
    bright_yellow: "#fcd675",
    bright_blue: "#f8a788"
  }),

  "rose-pine": upstream("Rose Pine", {
    background: "#faf4ed",
    backgroundPanel: "#fffaf3",
    selection: "#eae2e3",
    text: "#464261",
    textMuted: "#797593",
    border: "#9893a5",
    borderActive: "#286983",
    primary: "#286983",
    accent: "#ea9d34",
    info: "#286983",
    success: "#6d8f89",
    warning: "#ea9d34",
    error: "#b4637a"
  }),

  solitude: upstream("Solitude", {
    background: "#121212",
    backgroundPanel: "#121212",
    selection: "#212121",
    text: "#b4b4b4",
    textMuted: "#949494",
    border: "#323232",
    borderActive: "#e5e5e5",
    primary: "#e5e5e5",
    accent: "#d87c4a",
    info: "#d5d5d5",
    success: "#d5d5d5",
    warning: "#e5a72a",
    error: "#df6464"
  }),

  "tokyo-night": upstream("Tokyo Night", {
    background: "#1a1b26",
    backgroundPanel: "#16161e",
    selection: "#283457",
    text: "#c0caf5",
    textMuted: "#a9b1d6",
    border: "#15161e",
    borderActive: "#7aa2f7",
    primary: "#7aa2f7",
    accent: "#ff9e64",
    info: "#0db9d7",
    success: "#9ece6a",
    warning: "#e0af68",
    error: "#f7768e"
  }),

  vantablack: fromOmarchy("Vantablack", {
    background: "#000000",
    dark_background: "#090909",
    lighter_background: "#1a1a1a",
    foreground: "#ffffff",
    dark_foreground: "#505050",
    light_foreground: "#ececec",
    muted: "#7a7a7a",
    selection: "#1a1a1a",
    accent: "#8d8d8d",
    red: "#a4a4a4",
    green: "#b6b6b6",
    yellow: "#cecece",
    orange: "#b9b9b9",
    blue: "#8d8d8d",
    bright_red: "#a4a4a4",
    bright_green: "#b6b6b6",
    bright_yellow: "#cecece",
    bright_blue: "#8d8d8d"
  }),

  "vscode-dark-plus": upstream("VS Code Dark+", {
    background: "#1e1e1e",
    backgroundPanel: "#252526",
    selection: "#2a2d2e",
    text: "#d4d4d4",
    textMuted: "#a6a6a6",
    border: "#444444",
    borderActive: "#3794ff",
    primary: "#3794ff",
    accent: "#c586c0",
    info: "#59a4f9",
    success: "#0dbc79",
    warning: "#cca700",
    error: "#f48771"
  }),

  white: fromOmarchy("White", {
    background: "#ffffff",
    dark_background: "#f5f5f5",
    lighter_background: "#c0c0c0",
    foreground: "#000000",
    dark_foreground: "#c0c0c0",
    light_foreground: "#000000",
    muted: "#808080",
    selection: "#c0c0c0",
    accent: "#6e6e6e",
    red: "#2a2a2a",
    green: "#3a3a3a",
    yellow: "#4a4a4a",
    blue: "#1a1a1a",
    bright_red: "#2a2a2a",
    bright_green: "#3a3a3a",
    bright_yellow: "#4a4a4a",
    bright_blue: "#1a1a1a"
  })
} satisfies { readonly [Id in BuiltInThemeId]: BuiltInTheme }
