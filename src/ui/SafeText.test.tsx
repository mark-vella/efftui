import { describe, expect, test } from "bun:test"
import { act } from "react"

import { testRender } from "@opentui/react/test-utils"

import { SafeSpan, SafeText } from "./SafeText.tsx"

const hostile = "evil\u001b]52;c;aGk=\u0007\u000b\u000c name"

const shown = "evil ]52;c;aGk=    name"

const firstRow = async (node: React.ReactNode) => {
  const setup = await testRender(node, { width: 40, height: 2 })

  await act(() => setup.renderOnce())

  const [row = ""] = setup.captureCharFrame().split("\n")

  act(() => setup.renderer.destroy())

  return row.trimEnd()
}

describe("SafeText", () => {
  test("shows a string child's control characters and line separators as spaces", async () => {
    expect(await firstRow(<SafeText>{hostile}</SafeText>)).toBe(shown)
  })

  test("shows a string inside a fragment the same way", async () => {
    expect(
      await firstRow(
        <SafeText>
          <>{hostile}</>
        </SafeText>,
      ),
    ).toBe(shown)
  })

  test("shows a string inside a fragment inside a SafeSpan the same way", async () => {
    expect(
      await firstRow(
        <SafeText>
          <SafeSpan>
            <>
              <>{hostile}</>
            </>
          </SafeSpan>
        </SafeText>,
      ),
    ).toBe(shown)
  })
})
