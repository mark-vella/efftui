/**
 * Static member names, as `cevr/effect-oxlint`'s global-value walk reads them.
 * Only the part `require-force-kill-after` uses is kept.
 */
import type { ESTree } from "@oxlint/plugins";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

/** A member's name when it is static: `a.b`, `a["b"]`, or a template with no substitution. */
export const staticMemberName = (member: ESTree.MemberExpression): Option.Option<string> => {
  const property = member.property;
  if (!member.computed && property.type === "Identifier") return Option.some(property.name);
  if (property.type === "Literal" && Predicate.isString(property.value)) {
    return Option.some(property.value);
  }
  if (property.type === "TemplateLiteral" && property.expressions.length === 0) {
    return Option.fromNullishOr(property.quasis[0]?.value.cooked);
  }
  return Option.none();
};
