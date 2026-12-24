import { describe, expect, test } from "bun:test"

import { builtInThemes } from "@efftui/theme/catalog.ts"

import { paneFrame } from "./frame.ts"

describe("paneFrame", () => {
  test("puts a title's control characters and line separators on the border as spaces", () => {
    const { title } = paneFrame(builtInThemes["tokyo-night"].palette, "evil\u001b]52;c;aGk=\u0007 name", false)

    expect<string>(title).toBe(" evil ]52;c;aGk=  name ")
  })
})
