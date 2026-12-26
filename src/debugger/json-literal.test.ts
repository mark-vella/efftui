import { expect, test } from "bun:test"

import { jsonLiteral } from "./json-literal.ts"

test("keeps the key order and number format JSON.stringify writes", () => {
  expect(jsonLiteral({ b: 1, a: [1.5, 1e21, 0.1, -3], "10": null, "2": true })).toBe(
    '{"2":true,"10":null,"b":1,"a":[1.5,1e+21,0.1,-3]}',
  )
  expect(jsonLiteral(null)).toBe("null")
})

test("escapes quotes, control characters and lone surrogates, and leaves other text as it is", () => {
  expect(jsonLiteral('line\n"quoted" \u0007 \ud800')).toBe(String.raw`"line\n\"quoted\" \u0007 \ud800"`)
  expect(jsonLiteral("é 日本")).toBe('"é 日本"')
})
