---
name: centralize-workspace-dependency-constraints
subject: Dependency version declarations in pnpm workspaces that use catalogs.
requirement: "Define shared dependency version constraints in named workspace
  catalogs (`runtime` for shipped imports and `development` for tooling, types,
  and tests) and reference them with `catalog:runtime` or `catalog:development`
  in package manifests rather than bare `catalog:` or duplicated literal version
  specifications. Preserve intentionally different constraints using explicit
  package-specific exceptions."
purpose: Keep dependency versions centrally maintainable and consistent across
  workspace packages.
---
