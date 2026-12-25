// Converts an SGR-colored terminal snapshot (e.g. `herdr pane read --format ansi`)
// into a standalone HTML page sized to the terminal grid.
// Usage: bun tools/evidence/ansi-to-html.ts <in.ansi> <out.html> [title]

import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as String from "effect/String"

const [input, output, title = "efftui"] = process.argv.slice(2)
if (!input || !output) {
  console.error("usage: ansi-to-html.ts <in.ansi> <out.html> [title]")
  process.exit(2)
}

const DEFAULT_FG = "#cdd6f4"
const DEFAULT_BG = "#11111b"
const BASE16 = [
  "#45475a", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#bac2de",
  "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8",
]

const xterm256 = (n: number): string => {
  if (n < 16) return BASE16[n] ?? DEFAULT_FG
  if (n >= 232) {
    const v = 8 + (n - 232) * 10
    return `rgb(${v},${v},${v})`
  }
  const i = n - 16
  const steps = [0, 95, 135, 175, 215, 255]
  return `rgb(${steps[Math.floor(i / 36)]},${steps[Math.floor(i / 6) % 6]},${steps[i % 6]})`
}

type Style = {
  fg?: string | undefined
  bg?: string | undefined
  bold?: boolean | undefined
  dim?: boolean | undefined
  italic?: boolean | undefined
  underline?: boolean | undefined
  inverse?: boolean | undefined
}

const applySgr = (style: Style, params: ReadonlyArray<number>): Style => {
  let s = { ...style }
  for (let i = 0; i < params.length; i++) {
    const p = params[i] ?? 0
    if (p === 0) s = {}
    else if (p === 1) s.bold = true
    else if (p === 2) s.dim = true
    else if (p === 3) s.italic = true
    else if (p === 4) s.underline = true
    else if (p === 7) s.inverse = true
    else if (p === 22) (s.bold = false), (s.dim = false)
    else if (p === 23) s.italic = false
    else if (p === 24) s.underline = false
    else if (p === 27) s.inverse = false
    else if (p >= 30 && p <= 37) s.fg = BASE16[p - 30]
    else if (p >= 90 && p <= 97) s.fg = BASE16[p - 90 + 8]
    else if (p >= 40 && p <= 47) s.bg = BASE16[p - 40]
    else if (p >= 100 && p <= 107) s.bg = BASE16[p - 100 + 8]
    else if (p === 39) delete s.fg
    else if (p === 49) delete s.bg
    else if (p === 38 || p === 48) {
      const key = p === 38 ? "fg" : "bg"
      if (params[i + 1] === 5) {
        s[key] = xterm256(params[i + 2] ?? 0)
        i += 2
      } else if (params[i + 1] === 2) {
        s[key] = `rgb(${params[i + 2] ?? 0},${params[i + 3] ?? 0},${params[i + 4] ?? 0})`
        i += 4
      }
    }
  }
  return s
}

const escapeHtml = Function.flow(
  String.replaceAll("&", "&amp;"),
  String.replaceAll("<", "&lt;"),
  String.replaceAll(">", "&gt;"),
)

const css = (style: Style): string => {
  let fg = style.fg ?? DEFAULT_FG
  let bg = style.bg
  if (style.inverse) [fg, bg] = [bg ?? DEFAULT_BG, fg]
  const parts = [`color:${fg}`]
  if (bg) parts.push(`background:${bg}`)
  if (style.bold) parts.push("font-weight:700")
  if (style.dim) parts.push("opacity:0.6")
  if (style.italic) parts.push("font-style:italic")
  if (style.underline) parts.push("text-decoration:underline")
  return Array.join(parts, ";")
}

const raw = await Bun.file(input).text()
const lines = Function.pipe(raw, String.replaceAll("\r", ""), String.replace(/\n+$/, ""), String.split("\n"))
let style: Style = {}
let cols = 0
const html = Array.map(lines, (line) => {
  let out = ""
  let visible = 0
  const re = /\x1b\[([0-9;]*)m|\x1b\[[0-9;?]*[A-Za-z]|([^\x1b]+)/g
  for (const m of line.matchAll(re)) {
    if (m[1] !== undefined) style = applySgr(style, m[1] === "" ? [0] : Function.pipe(m[1], String.split(";"), Array.map(Number)))
    else if (m[2] !== undefined) {
      visible += [...m[2]].length
      out += `<span style="${css(style)}">${escapeHtml(m[2])}</span>`
    }
  }
  cols = Math.max(cols, visible)
  return `<div class="row">${out}</div>`
})

const page = String.stripMargin(`|<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
|html,body{margin:0;background:#ffffff}
|.frame{display:inline-block;margin:0;padding:14px 16px;background:${DEFAULT_BG};border-radius:8px}
|pre{margin:0;font-family:"CaskaydiaMono Nerd Font Mono","CaskaydiaMono NFM","Adwaita Mono",monospace;font-size:15px;line-height:17px;color:${DEFAULT_FG};white-space:pre}
|.row{height:17px}
|.row span{display:inline-block;height:17px;vertical-align:top}
|</style></head><body><div class="frame"><pre>${Array.join(html, "")}</pre></div></body></html>`)

await Bun.write(output, page)
console.log(JSON.stringify({ output, cols, rows: lines.length }))
