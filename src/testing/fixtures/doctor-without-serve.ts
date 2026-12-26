import { runCli } from "@efftui/app/cli.ts"

Bun.plugin({
  name: "serve-unavailable",
  setup(build) {
    build.onLoad({ filter: /\/src\/serve\/serve\.ts$/ }, () => ({
      contents: 'throw new Error("the serve program cannot load")',
      loader: "ts",
    }))
  },
})

runCli()
