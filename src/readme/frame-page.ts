import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as String from "effect/String"
import * as Hex from "effect/encoding/Hex"

import { TextAttributes } from "@opentui/core"
import type { CapturedFrame, CapturedSpan, RGBA } from "@opentui/core"

/** `color` as `#rrggbb`, ignoring its alpha. */
export const hexOf = (color: RGBA) => `#${Hex.encode(Uint8Array.from(Array.take(color.toInts(), 3)))}`

const escapeHtml = Function.flow(
  String.replaceAll("&", "&amp;"),
  String.replaceAll("<", "&lt;"),
  String.replaceAll(">", "&gt;"),
)

const has = (attributes: number, attribute: number) => (attributes & attribute) !== 0

const spanHtml = (span: CapturedSpan) => {
  const inverse = has(span.attributes, TextAttributes.INVERSE)
  const fg = hexOf(inverse ? span.bg : span.fg)
  const bg = hexOf(inverse ? span.fg : span.bg)

  const style = [
    `color:${fg}`,
    `background:${bg}`,
    `width:${span.width}ch`,
    ...(has(span.attributes, TextAttributes.BOLD) ? ["font-weight:700"] : []),
    ...(has(span.attributes, TextAttributes.DIM) ? ["opacity:.6"] : []),
    ...(has(span.attributes, TextAttributes.ITALIC) ? ["font-style:italic"] : []),
    ...(has(span.attributes, TextAttributes.UNDERLINE) ? ["text-decoration:underline"] : []),
  ]

  return `<span style="${Array.join(style, ";")}">${escapeHtml(span.text)}</span>`
}

/** The colour behind the frame's top-left cell, which the app paints with its theme's background. */
export const frameBackground = (frame: CapturedFrame) =>
  Array.head(frame.lines).pipe(
    Option.flatMap((line) => Array.head(line.spans)),
    Option.match({
      onNone: () => "#000000",
      onSome: (span) => hexOf(span.bg),
    }),
  )

/** The frame's text, row by row. */
export const frameText = (frame: CapturedFrame) =>
  Function.pipe(
    frame.lines,
    Array.map((line) =>
      Function.pipe(
        line.spans,
        Array.map((span) => span.text),
        Array.join(""),
      ),
    ),
    Array.join("\n"),
  )

/**
 * A page that draws `frame` cell for cell in a monospace font, padded in the frame's background inside `.frame`, which
 * is the box to screenshot.
 */
export const framePage = (frame: CapturedFrame) => {
  const rows = Array.map(
    frame.lines,
    (line) => `<div class="row">${Function.pipe(line.spans, Array.map(spanHtml), Array.join(""))}</div>`,
  )

  return String.stripMargin(
    `<!doctype html><html><head><meta charset="utf-8"><style>
    |html,body{margin:0;background:#ff00ff}
    |.frame{display:inline-block;padding:16px 18px;background:${frameBackground(frame)}}
    |.term{font-family:"CaskaydiaMono Nerd Font Mono","CaskaydiaMono NFM",monospace;font-size:15px;line-height:18px;white-space:pre}
    |.row{height:18px;display:flex}
    |.row span{display:inline-block;flex:none;height:18px;overflow:hidden}
    |</style></head><body><div class="frame"><div class="term">${Array.join(rows, "")}</div></div></body></html>`,
  )
}

export type TimedFrame = { readonly png: string; readonly millis: number }

/**
 * An ffmpeg concat list that shows each frame for its duration. The concat demuxer drops the last duration unless the
 * last file is listed again.
 */
export const concatList = (frames: Array.NonEmptyReadonlyArray<TimedFrame>) =>
  Array.join(
    [
      ...Array.map(frames, (frame) => `file '${frame.png}'\nduration ${frame.millis / 1000}`),
      `file '${Array.lastNonEmpty(frames).png}'`,
    ],
    "\n",
  )
