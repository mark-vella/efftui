// at: ./bad.ts
// expect: effectrc/no-reflect-apply x1
Reflect.apply(handler, null, args)

// at: ./good.ts
// accept: effectrc/no-reflect-apply
handler(request)
