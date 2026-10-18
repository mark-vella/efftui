import { describe, expect, test } from "bun:test"

import { wordmarkPalettes, wordmarkSvg } from "./wordmark.ts"

const pixelCount = 68

describe("wordmarkSvg", () => {
  for (const [scheme, palette] of Object.entries(wordmarkPalettes)) {
    test(`draws the ${scheme} wordmark: a framed pixel title over six waterfall bars`, () => {
      const svg = wordmarkSvg(palette)

      expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="150"')
      expect(svg).toContain(`stroke="${palette.border}"`)
      expect(svg).toContain(`<g fill="${palette.text}" shape-rendering="crispEdges">`)
      expect(svg.match(/<rect x="\d+" y="\d+" width="6" height="6"\/>/g)).toHaveLength(pixelCount)
      expect(svg.match(/rx="2" fill="#[0-9a-f]{6}"\/>/g)).toHaveLength(6)
      expect(svg).toContain(`<rect x="24.0" y="59" width="312.0" height="8" rx="2" fill="${palette.green}"/>`)
    })
  }
})
