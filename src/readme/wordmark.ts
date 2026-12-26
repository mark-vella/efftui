import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as String from "effect/String"

const glyphs = {
  e: [".....", ".....", ".###.", "#...#", "#####", "#....", ".####"],
  f: ["..##", ".#..", "####", ".#..", ".#..", ".#..", ".#.."],
  t: ["....", ".#..", "####", ".#..", ".#..", ".#..", "..##"],
  u: [".....", ".....", "#...#", "#...#", "#...#", "#..##", ".##.#"],
  i: [".#.", "...", "##.", ".#.", ".#.", ".#.", "###"],
} as const

const word = ["e", "f", "f", "t", "u", "i"] as const

export type WordmarkPalette = {
  readonly text: string
  readonly border: string
  readonly green: string
  readonly blue: string
  readonly peach: string
  readonly red: string
}

/** Catppuccin Mocha, for dark page backgrounds, and Latte, for light ones. */
export const wordmarkPalettes = {
  dark: { text: "#cdd6f4", border: "#89b4fa", green: "#a6e3a1", blue: "#89b4fa", peach: "#fab387", red: "#f38ba8" },
  light: { text: "#4c4f69", border: "#1e66f5", green: "#40a02b", blue: "#1e66f5", peach: "#fe640b", red: "#d20f39" },
} satisfies { readonly [Scheme in "dark" | "light"]: WordmarkPalette }

const cell = 6

const stroke = 3

const width = 360

const height = 150

const titleX = 30

const titleY = 3

const gap = 12

const borderY = titleY + 3.5 * cell

const letters = Array.map(word, (char) => glyphs[char])

const advances = Array.scan(letters, 0, (advance, glyph) => advance + glyph[0].length + 1)

const titleWidth = (Array.lastNonEmpty(advances) - 1) * cell

const cells = Array.flatMap(Array.zip(letters, advances), ([glyph, advance]) =>
  Array.flatMap(glyph, (row: string, y) =>
    Function.pipe(
      Array.fromIterable(row),
      Array.map((pixel, x) => ({ pixel, at: [advance + x, y] as const })),
      Array.filter((placed) => placed.pixel === "#"),
      Array.map((placed) => placed.at),
    ),
  ),
)

/** Each waterfall row as [indent, start, length, colour]: children indent and start after their parent. */
const spans = [
  [0, 0, 1, "green"],
  [1, 0.02, 0.18, "blue"],
  [1, 0.22, 0.62, "green"],
  [2, 0.24, 0.3, "blue"],
  [2, 0.56, 0.26, "peach"],
  [1, 0.86, 0.12, "red"],
] as const

const left = stroke / 2

const right = width - stroke / 2

const bottom = height - stroke / 2

const r = 8

const gapStart = titleX - gap

const gapEnd = titleX + titleWidth + gap

const frame = Array.join(
  [
    `M${gapEnd} ${borderY}H${right - r}Q${right} ${borderY} ${right} ${borderY + r}`,
    `V${bottom - r}Q${right} ${bottom} ${right - r} ${bottom}`,
    `H${left + r}Q${left} ${bottom} ${left} ${bottom - r}`,
    `V${borderY + r}Q${left} ${borderY} ${left + r} ${borderY}H${gapStart}`,
  ],
  "",
)

const title = Function.pipe(
  cells,
  Array.map(([x, y]) => `<rect x="${titleX + x * cell}" y="${titleY + y * cell}" width="${cell}" height="${cell}"/>`),
  Array.join(""),
)

const barLeft = 24

const barRight = width - 24

const rowHeight = 14

const rows = (palette: WordmarkPalette) =>
  Function.pipe(
    spans,
    Array.map(([indent, start, length, colour], i) => {
      const x0 = barLeft + indent * 10
      const span = barRight - x0
      const x = x0 + start * span
      const y = titleY + 7 * cell + 14 + i * rowHeight

      return `<rect x="${x.toFixed(1)}" y="${y}" width="${(length * span).toFixed(1)}" height="8" rx="2" fill="${palette[colour]}"/>`
    }),
    Array.join(""),
  )

/**
 * The README wordmark: "efftui" in pixel letters set into the top border of a pane, as efftui titles its panes, over a
 * small span waterfall, drawn in `palette`.
 */
export const wordmarkSvg = (palette: WordmarkPalette) =>
  String.stripMargin(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="efftui">
    |<path d="${frame}" fill="none" stroke="${palette.border}" stroke-width="${stroke}"/>
    |<g fill="${palette.text}" shape-rendering="crispEdges">${title}</g>
    |${rows(palette)}
    |</svg>
    |`,
  )
