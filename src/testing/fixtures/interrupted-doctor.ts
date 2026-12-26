import { runCli } from "@efftui/app/cli.ts"

Bun.plugin({
  name: "hold-doctor-import",
  setup(build) {
    build.onLoad({ filter: /\/src\/app\/run-tui\.ts$/ }, () => ({
      contents:
        'import { Console, Effect } from "effect"; await Effect.runPromise(Console.log("doctor held").pipe(Effect.andThen(Effect.never)));',
      loader: "ts",
    }))
  },
})

runCli()
