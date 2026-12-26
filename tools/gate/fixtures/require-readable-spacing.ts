// at: ./bad.ts
// expect: effectrc/require-readable-spacing x1
const total = a + b
return total

// at: ./good.ts
// accept: effectrc/require-readable-spacing
const total = a + b

return total
