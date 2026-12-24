// at: ./bad.ts
// expect: effectrc/no-static-effect-service-forwarders x1
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"

class Users extends Context.Service<Users, UsersService>()("app/Users") {
  static find = (id: string) => Effect.flatMap(Users, (u) => u.find(id))
}

// at: ./good.ts
// accept: effectrc/no-static-effect-service-forwarders
import * as Effect from "effect/Effect"

const findUser = Effect.fn("findUser")(function* (id: string) {
  const users = yield* Users
  return yield* users.find(id)
})
