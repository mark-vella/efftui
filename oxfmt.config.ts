import { defineConfig } from "oxfmt"

/** Configuration for Oxfmt code and import formatting across the workspace. */
export default defineConfig({
  printWidth: 120,
  semi: false,
  singleQuote: false,
  trailingComma: "all",
  sortPackageJson: {
    sortScripts: false,
  },
  sortImports: {
    ignoreCase: false,
    sortSideEffects: false,
    customGroups: [
      { groupName: "side_effects", selector: "side_effect" },
      {
        groupName: "scoped",
        selector: "external",
        elementNamePattern: ["@*/**"],
      },
    ],
    groups: ["side_effects", ["builtin", "external"], "scoped", "internal", ["parent", "sibling", "index"], "unknown"],
  },
  ignorePatterns: [
    "**/*.tsbuildinfo",
    "**/.alchemy/**",
    "**/build/**",
    "**/dist/**",
    ".agents/**",
    ".claude/**",
    "node_modules/**",
    "pnpm-lock.yaml",
    "repos/**",
    "skills/**",
    "tools/**",
    ".grok/**",
    ".hermes/**",
    ".pi/**",
    "licenses/**",
    "skills-lock.json",
  ],
})
