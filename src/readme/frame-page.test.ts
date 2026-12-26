import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"

import { RGBA, TextAttributes } from "@opentui/core"
import type { CapturedFrame } from "@opentui/core"

import * as FramePage from "./frame-page.ts"

const ink = RGBA.fromHex("#cdd6f4")

const paper = RGBA.fromHex("#1e1e2e")

const accent = RGBA.fromHex("#fab387")

const frame: CapturedFrame = {
  cols: 6,
  rows: 2,
  cursor: [0, 0],
  lines: [
    {
      spans: [
        { text: "a<b", fg: ink, bg: paper, attributes: TextAttributes.BOLD, width: 3 },
        { text: "&c", fg: accent, bg: paper, attributes: TextAttributes.INVERSE | TextAttributes.UNDERLINE, width: 3 },
      ],
    },
    { spans: [{ text: "dim   ", fg: ink, bg: paper, attributes: TextAttributes.DIM, width: 6 }] },
  ],
}

describe("framePage", () => {
  test("draws each span in its colours and attributes, at its width in cells", () => {
    const page = FramePage.framePage(frame)

    expect(page).toContain(
      '<div class="row"><span style="color:#cdd6f4;background:#1e1e2e;width:3ch;font-weight:700">a&lt;b</span>' +
        '<span style="color:#1e1e2e;background:#fab387;width:3ch;text-decoration:underline">&amp;c</span></div>',
    )
    expect(page).toContain(
      '<div class="row"><span style="color:#cdd6f4;background:#1e1e2e;width:6ch;opacity:.6">dim   </span></div>',
    )
  })

  test("pads the frame in the colour behind its top-left cell", () => {
    expect(FramePage.frameBackground(frame)).toBe("#1e1e2e")
    expect(FramePage.framePage(frame)).toContain(".frame{display:inline-block;padding:16px 18px;background:#1e1e2e}")
  })
})

describe("frameText", () => {
  test("joins the spans of each row", () => {
    expect(FramePage.frameText(frame)).toBe("a<b&c\ndim   ")
  })
})

describe("concatList", () => {
  test("lists each frame for its duration, then the last frame again so its duration is kept", () => {
    const list = FramePage.concatList([
      { png: "/work/frame-0000.png", millis: 200 },
      { png: "/work/frame-0001.png", millis: 90 },
    ])

    expect(list).toBe(
      Array.join(
        [
          "file '/work/frame-0000.png'",
          "duration 0.2",
          "file '/work/frame-0001.png'",
          "duration 0.09",
          "file '/work/frame-0001.png'",
        ],
        "\n",
      ),
    )
  })
})
