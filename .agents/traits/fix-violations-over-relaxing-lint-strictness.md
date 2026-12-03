---
name: fix-violations-over-relaxing-lint-strictness
subject: Decisions about adopting a stricter lint rule, category, or preset that
  reports many existing violations.
requirement: Adopt the stricter setting and fix the violations it reports,
  however many there are. Do not leave a rule or category off, or at warn,
  because of the number of sites. Turn a rule off only when it cannot apply to
  the code or reports a demonstrated false positive, and state that reason
  beside the setting.
purpose: Keep lint strictness from eroding to match the current state of the code.
---
