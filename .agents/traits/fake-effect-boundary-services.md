---
name: fake-effect-boundary-services
subject: >-
  Test layers that replace a service so the code under test runs without the
  outside world.
requirement: >-
  When Effect provides the service at the boundary (such as `HttpClient`,
  `Socket.WebSocketConstructor`, `KeyValueStore` or `FileSystem`), replace
  that service and run the project's own services built on it for real.
  Script what the far side sends and assert on what was sent; do not reimplement
  the far side (a simulated server, room or other players) in the test. A fake
  that keeps state is allowed only when one shared set of test cases runs
  against both the fake and the real service.
applicability: >-
  Does not apply to pure tests that never run effects. If a project service
  provides the boundary service itself, give it a dependency-preserving layer
  that requires the boundary service instead, so a test can supply the fake. A
  port owned by a domain package is a boundary too: its callers may use a
  scripted fake of the port, while the adapter's own tests fake the vendor's
  transport.
purpose: >-
  Wrappers, codecs and connection handling are where integration bugs live,
  and a stub of the project's own service skips them. Effect's boundary
  services are small and made to be replaced, so the fake stays dumb, while a
  rebuilt far side is a second implementation that still bypasses the
  transport. Shared cases remove that risk, because a fake that drifts fails them.
---
```ts
// Instead of: stubbing the project's service and simulating the room behind it
const link = RaceLink.of({
  join: () => Stream.fromQueue(inbox),
  tell: (message) => deliver(Room.hear(seats, { from: "me", message, seed })),
})

// Write: a dependency-preserving layer that requires the boundary service, and a fake socket
export interface IRaceLink { /* … */ }
export class RaceLink extends Context.Service<RaceLink, IRaceLink>()("@app/RaceLink") {}
export const makeRaceLink = Effect.gen(function* () {
  const constructor = yield* Socket.WebSocketConstructor
  return RaceLink.of({ /* … */ })
})
export const raceLinkLayer = Layer.effect(RaceLink, makeRaceLink)

// In tests, supply the fake boundary service to the real project layers
const testLayer = tellRoomLayer.pipe(
  Layer.provideMerge(raceLinkLayer),
  Layer.provide(Layer.succeed(Socket.WebSocketConstructor, fakeSocket)),
)
yield* room.say(Race.FromRoom.cases.Lobby.make({ players: 3, busy: false }))
yield* room.heardUntil(Race.ToRoom.guards.RequestedStart)
```

Keep the fake to the boundary's own interface: push scripted frames in, record what goes out. Test
the far side's logic in its own tests, and check that both sides agree in one real client/server
test.
