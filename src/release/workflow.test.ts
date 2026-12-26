import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as FileSystem from "effect/FileSystem"
import * as Formatter from "effect/Formatter"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { targets } from "./targets.ts"

const it = testEffect(BunServices.layer)

type Step = typeof Step.Type

const Step = Schema.JsonObject

const Job = Schema.StructWithRest(Schema.Struct({ steps: Schema.Array(Step) }), [Schema.JsonObject])

type Workflow = typeof Workflow.Type

const Workflow = Schema.StructWithRest(Schema.Struct({ jobs: Schema.Record(Schema.String, Job) }), [Schema.JsonObject])

type Jobs = Workflow["jobs"]

const releaseWorkflow = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(path.resolve(import.meta.dirname, "..", "..", ".github/workflows/release.yml"))

  return yield* Function.pipe(Bun.YAML.parse(text), Schema.decodeUnknownEffect(Workflow))
})

type Field = Schema.Json | undefined | Fields

type Fields = { readonly [key: string]: Field }

type Pinned = {
  readonly needs: string | ReadonlyArray<string> | undefined
  readonly if: Field
  readonly environment: Field
  readonly permissions: Field
  readonly "runs-on": Field
  readonly strategy: Field
  readonly "continue-on-error": Field
  readonly defaults: Field
}

const absent: Pinned = {
  needs: undefined,
  if: undefined,
  environment: undefined,
  permissions: undefined,
  "runs-on": undefined,
  strategy: undefined,
  "continue-on-error": undefined,
  defaults: undefined,
}

const pushOnly = "github.event_name == 'push'"

const readContents = { contents: "read" }

const matrix = {
  include: [
    { target: "linux-x64", runner: "ubuntu-24.04" },
    { target: "linux-arm64", runner: "ubuntu-24.04-arm" },
    { target: "darwin-arm64", runner: "macos-15" },
  ],
}

const pinnedJobs: Record.ReadonlyRecord<string, Pinned> = {
  check: { ...absent, "runs-on": "ubuntu-24.04", permissions: readContents },
  build: {
    ...absent,
    strategy: { "fail-fast": false, matrix },
    "runs-on": `\${{ matrix.runner }}`,
    permissions: readContents,
  },
  smoke: {
    ...absent,
    needs: "build",
    strategy: { "fail-fast": false, matrix },
    "runs-on": `\${{ matrix.runner }}`,
    permissions: readContents,
  },
  "verify-publish": { ...absent, needs: ["check", "smoke"], "runs-on": "ubuntu-24.04", permissions: readContents },
  "publish-npm": {
    ...absent,
    if: pushOnly,
    needs: ["check", "smoke", "verify-publish"],
    "runs-on": "ubuntu-24.04",
    environment: "release",
    permissions: { contents: "read", "id-token": "write" },
  },
  "github-release": {
    ...absent,
    if: pushOnly,
    needs: "publish-npm",
    "runs-on": "ubuntu-24.04",
    environment: "release",
    permissions: readContents,
  },
}

const gateJobs = ["check", "build", "smoke", "verify-publish"]

const gateSteps = {
  check: { command: "release check", run: `bun run release check \${RELEASE_TAG:+--tag "$RELEASE_TAG"}` },
  smoke: { command: "release smoke", run: `bun run release smoke \${RELEASE_TAG:+--tag "$RELEASE_TAG"}` },
  "verify-publish": {
    command: "release publish",
    run: `bun run release publish --dry-run \${RELEASE_TAG:+--tag "$RELEASE_TAG"}`,
  },
}

const show = (value: Field) => (value === undefined ? "absent" : Formatter.formatJson(value))

const isFields = (value: Field): value is Fields => Predicate.isObject(value)

const differences = (input: {
  readonly owner: string
  readonly path: ReadonlyArray<string>
  readonly actual: Field
  readonly pinned: Field
}): ReadonlyArray<string> => {
  const { owner, path, actual, pinned } = input

  if (isFields(actual) && isFields(pinned)) {
    return Function.pipe(
      Object.keys(pinned),
      Array.union(Object.keys(actual)),
      Array.flatMap((key: string) =>
        differences({ owner, path: [...path, key], actual: actual[key], pinned: pinned[key] }),
      ),
    )
  }

  return Equal.equals(actual, pinned) ? [] : [`${owner} ${path.join(".")}: ${show(actual)}, pinned ${show(pinned)}`]
}

const fieldFaults = (workflow: Workflow) => [
  ...differences({
    owner: "workflow",
    path: [],
    actual: { permissions: workflow["permissions"], defaults: workflow["defaults"] },
    pinned: { permissions: {}, defaults: undefined },
  }),
  ...Array.filterMap(Record.keys(workflow.jobs), (name) =>
    Record.has(pinnedJobs, name) ? Result.failVoid : Result.succeed(`unexpected job ${name}`),
  ),
  ...Array.flatMap(Record.toEntries(pinnedJobs), ([name, pinned]) =>
    Function.pipe(
      workflow.jobs,
      Record.get(name),
      Option.match({
        onNone: () => [`missing job ${name}`],
        onSome: (job) =>
          differences({ owner: name, path: [], actual: Record.map(pinned, (_, field) => job[field]), pinned }),
      }),
    ),
  ),
]

const needsOf = (jobs: Record.ReadonlyRecord<string, Pinned>, name: string): ReadonlyArray<string> => {
  const maybeNeeds = Record.get(jobs, name).pipe(Option.flatMap((job) => Option.fromNullishOr(job.needs)))

  return Option.match(maybeNeeds, {
    onNone: () => [],
    onSome: (named) => (Predicate.isString(named) ? [named] : named),
  })
}

const upstreamOf = (jobs: Record.ReadonlyRecord<string, Pinned>, name: string): ReadonlySet<string> => {
  const seen = new Set<string>()
  const pending = [...needsOf(jobs, name)]

  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (!seen.has(next)) {
      seen.add(next)
      pending.push(...needsOf(jobs, next))
    }
  }

  return seen
}

const ungated = (jobs: Record.ReadonlyRecord<string, Pinned>) =>
  Function.pipe(
    jobs,
    Record.keys,
    Array.difference(gateJobs),
    Array.filterMap((job) => {
      const upstream = upstreamOf(jobs, job)

      const missing = Function.pipe(
        gateSteps,
        Record.keys,
        Array.filter((gate) => !upstream.has(gate)),
      )

      return Array.isReadonlyArrayNonEmpty(missing) ? Result.succeed({ job, missing }) : Result.failVoid
    }),
  )

const stepsPastFailure = (jobs: Jobs) =>
  Function.pipe(
    jobs,
    Record.toEntries,
    Array.flatMap(([name, job]) =>
      Function.pipe(
        job.steps,
        Array.filter((step) => step["continue-on-error"] !== undefined),
        Array.map(
          (step) =>
            `${name} step ${show(step["run"] ?? step["uses"])} continue-on-error: ${show(step["continue-on-error"])}`,
        ),
      ),
    ),
  )

const runsCommand = (step: Step, command: string) => Predicate.isString(step["run"]) && step["run"].includes(command)

const gateStepFaults = (jobs: Jobs) =>
  Function.pipe(
    gateSteps,
    Record.toEntries,
    Array.flatMap(([name, gate]) => {
      const found = Function.pipe(
        jobs,
        Record.get(name),
        Option.match({
          onNone: () => [],
          onSome: (job) => Array.filter(job.steps, (step) => runsCommand(step, gate.command)),
        }),
      )

      return found.length === 1
        ? Array.flatMap(found, (step) =>
            differences({ owner: `${name} ${gate.command} step`, path: [], actual: step, pinned: { run: gate.run } }),
          )
        : [`${name} has ${found.length} steps that run ${gate.command}`]
    }),
  )

const withJob = (
  workflow: Workflow,
  input: {
    readonly name: string
    readonly change: Record.ReadonlyRecord<string, Schema.Json>
  },
): Workflow => {
  const { name, change } = input

  return {
    ...workflow,
    jobs: Function.pipe(
      workflow.jobs,
      Record.get(name),
      Option.match({
        onNone: () => workflow.jobs,
        onSome: (job) => Record.set(workflow.jobs, name, { ...job, ...change }),
      }),
    ),
  }
}

const withStepRunning = (
  workflow: Workflow,
  input: {
    readonly name: string
    readonly command: string
    readonly change: (step: Step) => Step
  },
) => {
  const { name, command, change } = input

  return Function.pipe(
    workflow.jobs,
    Record.get(name),
    Option.match({
      onNone: () => workflow,
      onSome: (job) =>
        withJob(workflow, {
          name,
          change: {
            steps: Array.map(job.steps, (step) => (runsCommand(step, command) ? change(step) : step)),
          },
        }),
    }),
  )
}

it.live("has exactly the pinned jobs, each with its pinned needs, conditions, credentials and runners", () =>
  Effect.gen(function* () {
    const workflow = yield* releaseWorkflow

    expect(fieldFaults(workflow)).toEqual([])
    expect(ungated(pinnedJobs)).toEqual([])
  }),
)

it.live("reports a job given an environment, or credentials, it is not pinned to", () =>
  Effect.gen(function* () {
    const workflow = yield* releaseWorkflow

    expect(fieldFaults(withJob(workflow, { name: "build", change: { environment: "Release" } }))).toEqual([
      'build environment: "Release", pinned absent',
    ])
    expect(fieldFaults(withJob(workflow, { name: "check", change: { environment: "production" } }))).toEqual([
      'check environment: "production", pinned absent',
    ])
    expect(fieldFaults(withJob(workflow, { name: "publish-npm", change: { environment: "Release" } }))).toEqual([
      'publish-npm environment: "Release", pinned "release"',
    ])
    expect(
      fieldFaults(
        withJob(workflow, { name: "check", change: { permissions: { contents: "read", "id-token": "write" } } }),
      ),
    ).toEqual(['check permissions.id-token: "write", pinned absent'])
    expect(fieldFaults({ ...workflow, permissions: { contents: "write" } })).toEqual([
      'workflow permissions.contents: "write", pinned absent',
    ])
  }),
)

it.live("reports a changed job graph, and a pinned graph that no longer gates publishing", () =>
  Effect.gen(function* () {
    const workflow = yield* releaseWorkflow

    const bypassed = withJob(
      withJob(workflow, { name: "publish-npm", change: { needs: ["smoke", "verify-publish"] } }),
      { name: "verify-publish", change: { needs: ["smoke"] } },
    )

    expect(fieldFaults(bypassed)).toEqual([
      'verify-publish needs: ["smoke"], pinned ["check","smoke"]',
      'publish-npm needs: ["smoke","verify-publish"], pinned ["check","smoke","verify-publish"]',
    ])
    expect(
      ungated({
        ...pinnedJobs,
        "verify-publish": { ...absent, needs: ["smoke"] },
        "publish-npm": { ...absent, needs: ["smoke", "verify-publish"] },
      }),
    ).toEqual([
      { job: "publish-npm", missing: ["check"] },
      { job: "github-release", missing: ["check"] },
    ])
    expect(
      fieldFaults({
        ...workflow,
        jobs: Record.set(workflow.jobs, "publish-fast", {
          if: pushOnly,
          needs: "build",
          environment: "release",
          permissions: { contents: "read", "id-token": "write" },
          steps: [{ run: 'bun run release publish --tag "$RELEASE_TAG"' }],
        }),
      }),
    ).toEqual(["unexpected job publish-fast"])
    expect(fieldFaults({ ...workflow, jobs: Record.remove(workflow.jobs, "verify-publish") })).toEqual([
      "missing job verify-publish",
    ])
  }),
)

it.live("reports a job that runs past a failed, skipped or cancelled one, or past its own failure", () =>
  Effect.gen(function* () {
    const workflow = yield* releaseWorkflow

    expect(
      fieldFaults(
        withJob(workflow, { name: "publish-npm", change: { if: "success() || github.event_name == 'push'" } }),
      ),
    ).toEqual([`publish-npm if: "success() || github.event_name == 'push'", pinned "github.event_name == 'push'"`])
    expect(fieldFaults(withJob(workflow, { name: "verify-publish", change: { if: "Always()" } }))).toEqual([
      'verify-publish if: "Always()", pinned absent',
    ])
    expect(fieldFaults(withJob(workflow, { name: "check", change: { "continue-on-error": true } }))).toEqual([
      "check continue-on-error: true, pinned absent",
    ])
    expect(fieldFaults(withJob(workflow, { name: "smoke", change: { "continue-on-error": false } }))).toEqual([
      "smoke continue-on-error: false, pinned absent",
    ])
    expect(stepsPastFailure(workflow.jobs)).toEqual([])
    expect(
      stepsPastFailure(
        withStepRunning(workflow, {
          name: "publish-npm",
          command: "release publish",
          change: (step) => ({
            ...step,
            "continue-on-error": `\${{ matrix.experimental }}`,
          }),
        }).jobs,
      ),
    ).toEqual([
      `publish-npm step "bun run release publish --tag \\"$RELEASE_TAG\\"" continue-on-error: "\${{ matrix.experimental }}"`,
    ])
  }),
)

it.live("runs each gate command in exactly one step that holds only its run, with no defaults", () =>
  Effect.gen(function* () {
    const workflow = yield* releaseWorkflow

    expect(gateStepFaults(workflow.jobs)).toEqual([])
    expect(
      gateStepFaults(
        withStepRunning(workflow, {
          name: "check",
          command: "release check",
          change: (step) => ({
            ...step,
            if: "github.event_name != 'push'",
          }),
        }).jobs,
      ),
    ).toEqual([`check release check step if: "github.event_name != 'push'", pinned absent`])
    expect(
      gateStepFaults(
        withStepRunning(workflow, {
          name: "check",
          command: "release check",
          change: (step) => ({ ...step, shell: "true {0}" }),
        }).jobs,
      ),
    ).toEqual(['check release check step shell: "true {0}", pinned absent'])
    expect(
      gateStepFaults(
        withStepRunning(workflow, {
          name: "smoke",
          command: "release smoke",
          change: (step) => ({
            ...step,
            run: `${gateSteps.smoke.run} || true`,
          }),
        }).jobs,
      ),
    ).toEqual([
      `smoke release smoke step run: "bun run release smoke \${RELEASE_TAG:+--tag \\"$RELEASE_TAG\\"} || true", pinned "bun run release smoke \${RELEASE_TAG:+--tag \\"$RELEASE_TAG\\"}"`,
    ])
    expect(
      gateStepFaults(
        Function.pipe(
          workflow.jobs,
          Record.get("check"),
          Option.match({
            onNone: () => workflow,
            onSome: (job) =>
              withJob(workflow, {
                name: "check",
                change: { steps: [...job.steps, { run: "bun run release check --help" }] },
              }),
          }),
        ).jobs,
      ),
    ).toEqual(["check has 2 steps that run release check"])
    expect(
      fieldFaults(withJob(workflow, { name: "check", change: { defaults: { run: { shell: "true {0}" } } } })),
    ).toEqual(['check defaults: {"run":{"shell":"true {0}"}}, pinned absent'])
    expect(fieldFaults({ ...workflow, defaults: { run: { shell: "true {0}" } } })).toEqual([
      'workflow defaults: {"run":{"shell":"true {0}"}}, pinned absent',
    ])
  }),
)

const nodeSetups = (job: { readonly steps: ReadonlyArray<Step> }) =>
  Function.pipe(
    job.steps,
    Array.filter((step) => Predicate.isString(step["uses"]) && step["uses"].startsWith("actions/setup-node@")),
    Array.map((step) => step["with"]),
  )

// npm refuses to run in a checkout whose package.json names another Node under devEngines.
it.live("publishes with the Node that package.json names", () =>
  Effect.gen(function* () {
    const { jobs } = yield* releaseWorkflow

    expect(Function.pipe(jobs, Record.get("verify-publish"), Option.map(nodeSetups))).toEqual(
      Option.some([{ "node-version-file": "package.json" }]),
    )
    expect(Function.pipe(jobs, Record.get("publish-npm"), Option.map(nodeSetups))).toEqual(
      Option.some([{ "node-version-file": "package.json", "registry-url": "https://registry.npmjs.org" }]),
    )
  }),
)

it.live("builds and smoke-tests every target on its own runner", () =>
  Effect.gen(function* () {
    const workflow = yield* releaseWorkflow
    const ids = Array.map(targets, (target) => target.id).toSorted()

    expect(ids).toEqual(["darwin-arm64", "linux-arm64", "linux-x64"])
    expect(Array.map(matrix.include, (entry) => entry.target).toSorted()).toEqual(ids)

    expect(
      fieldFaults(
        withJob(workflow, {
          name: "smoke",
          change: { strategy: { "fail-fast": false, matrix: { node: [24], ...matrix } } },
        }),
      ),
    ).toEqual(["smoke strategy.matrix.node: [24], pinned absent"])
    expect(
      fieldFaults(
        withJob(workflow, {
          name: "smoke",
          change: {
            strategy: {
              "fail-fast": false,
              matrix: {
                include: Array.map(matrix.include, (entry) =>
                  entry.target === "darwin-arm64" ? { ...entry, runner: "ubuntu-24.04" } : entry,
                ),
              },
            },
          },
        }),
      ),
    ).toEqual([
      'smoke strategy.matrix.include: [{"target":"linux-x64","runner":"ubuntu-24.04"},{"target":"linux-arm64","runner":"ubuntu-24.04-arm"},{"target":"darwin-arm64","runner":"ubuntu-24.04"}], pinned [{"target":"linux-x64","runner":"ubuntu-24.04"},{"target":"linux-arm64","runner":"ubuntu-24.04-arm"},{"target":"darwin-arm64","runner":"macos-15"}]',
    ])
    expect(fieldFaults(withJob(workflow, { name: "build", change: { "runs-on": "ubuntu-24.04" } }))).toEqual([
      `build runs-on: "ubuntu-24.04", pinned "\${{ matrix.runner }}"`,
    ])
  }),
)
