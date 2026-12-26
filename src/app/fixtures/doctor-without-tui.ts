import { runCli } from "@efftui/app/cli.ts"

Bun.plugin({
  name: "tui-unavailable",
  setup(build) {
    build.onLoad({ filter: /\/src\/app\/run-tui\.ts$/ }, () => ({
      contents: 'throw new Error("the TUI program cannot load")',
      loader: "ts",
    }))
  },
})

runCli()
