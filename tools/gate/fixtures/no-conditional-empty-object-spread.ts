// at: ./bad.ts
// expect: effectrc/no-conditional-empty-object-spread x1
const payload = { id, ...(email ? { email } : {}) }

// at: ./good.ts
// accept: effectrc/no-conditional-empty-object-spread
const payload: { id: string; email?: string } = { id }
if (email !== undefined) {
  payload.email = email
}
