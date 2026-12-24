// at: ./bad.ts
// expect: effectrc/no-unsafe-dictionary-type x1
type HeadersMap = Record<string, unknown>

// at: ./good.ts
// accept: effectrc/no-unsafe-dictionary-type
type HeadersMap = Record<string, string>
