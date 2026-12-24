---
name: avoid-nested-ternaries
subject: Application-owned TypeScript conditional expressions, including view callbacks.
requirement: Do not put one ternary inside another, including inside call
  arguments or object literals within a branch (`no-nested-ternary` enforces
  direct nesting). Replace multi-branch conditionals with `Match` for named
  cases or a braced `if`/`else` for predicates. A single short two-way ternary
  is fine.
purpose: A reader should not have to pair distant question marks and colons to
  find the selected result.
---
