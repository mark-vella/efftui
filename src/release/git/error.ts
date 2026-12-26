import * as Schema from "effect/Schema"

export class CommandFailed extends Schema.TaggedError<CommandFailed, { readonly brand: unique symbol }>()(
  "Git.CommandFailed",
  {
    operation: Schema.Literals([
      "open",
      "status",
      "headCommit",
      "headSubject",
      "tagCommit",
      "commitFile",
      "unstageFile",
      "createTag",
      "push",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message() {
    const outcome = {
      open: "Git could not open the release repository; run the release command from the repository checkout",
      status: "Git could not read the release worktree status",
      headCommit: "Git could not read the commit at HEAD",
      headSubject: "Git could not read the commit message at HEAD",
      tagCommit: "Git could not read the release tag's commit",
      commitFile: "Git could not complete the release commit; check git status before running release version again",
      unstageFile: "Git could not unstage the release file; check git status before running release version again",
      createTag: "Git could not create the release tag",
      push: "Git could not confirm the push of main and the release tag to origin; fix the reported cause, then rerun release version with the same version and --push",
    }[this.operation]

    return outcome
  }
}
