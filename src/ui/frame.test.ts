import { describe, expect, test } from "bun:test"

import { paneFrame } from "./frame.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"

describe("paneFrame", () => {
  test("puts a title's control characters and line separators on the border as spaces", () => {
    const { title } = paneFrame(builtInThemes["tokyo-night"].palette, "evil\x1b]52;c;aGk=\x07 name", false)

    expect<string>(title).toBe(" evil ]52;c;aGk=  name ")
  })
})
