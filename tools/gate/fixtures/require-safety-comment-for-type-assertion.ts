// at: ./bad.ts
// expect: effectrc/require-safety-comment-for-type-assertion x1
const port = rawPort as Port

// at: ./good.ts
// accept: effectrc/require-safety-comment-for-type-assertion
// SAFETY: rawPort was checked to be an integer in 1..65535 by validatePort.
const port = rawPort as Port
