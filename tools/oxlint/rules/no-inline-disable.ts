import { defineRule } from "@oxlint/plugins";

/**
 * Rules already enforced by `effectrc/no-disabled-type-assertion-rules`.
 * Skipping them here prevents duplicate diagnostics on the same comment.
 */
const typeAssertionRules: ReadonlySet<string> = new Set([
	"effectrc/no-chained-type-assertions",
	"effectrc/no-widen-then-assert",
	"effectrc/require-safety-comment-for-type-assertion",
	"effectrc/no-disabled-type-assertion-rules",
	"effecttsgo/unsafe-effect-type-assertion",
	"typescript/consistent-type-assertions",
	"typescript/no-unsafe-type-assertion",
]);

const lintDirectivePattern = /^\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?=\s|$)(.*)$/su;

const effectDiagnosticsPattern = /(?:^|\r?\n)[\t ]*(?:\*[\t ]*)?@effect-diagnostics(?:-[a-z-]+)?(?=\s|$)/u;

/** Rule names are compared with `@typescript-eslint/` read as `typescript/`. */
function normalizeRuleName(rule: string): string {
	return rule.trim().replace(/^@?typescript-eslint\//u, "typescript/");
}

/** The rule names a lint disable directive lists, or null when the comment is not a lint disable directive. */
function lintDirectiveRules(value: string): readonly string[] | null {
	const match = lintDirectivePattern.exec(value);
	if (match === null) {
		return null;
	}
	const list = (match[1] ?? "").split(/\s--\s|\s--$/u)[0] ?? "";
	return list
		.split(",")
		.map(normalizeRuleName)
		.filter((rule) => rule.length > 0);
}

/** Disallow inline lint disable directives and `@effect-diagnostics` suppression comments. */
export const noInlineDisableRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Disallow inline `oxlint-disable*`, `eslint-disable*`, and `@effect-diagnostics*` suppression comments.",
		},
		messages: {
			lintDisable:
				"Inline lint disable comment for `{{rules}}` hides a rule violation instead of resolving it. Inline suppressions bypass reviewable policy boundaries and accumulate unnoticed across files. Fix: fix the code to satisfy the rule, or add a scoped trailing entry to `overrides` in `oxlint.config.ts` with a one-line reason.",
			effectDiagnostics:
				"Inline `@effect-diagnostics` comment suppresses an Effect language-service check inside source code. Inline suppressions bypass the shared diagnostic gate and make exceptions harder to audit. Fix: fix the code to satisfy the diagnostic, or add a scoped trailing entry to `overrides` under `@effect/language-service` in `tsconfig.json`.",
		},
	},
	createOnce(context) {
		return {
			Program() {
				for (const comment of context.sourceCode.getAllComments()) {
					if (effectDiagnosticsPattern.test(comment.value)) {
						context.report({ node: comment, messageId: "effectDiagnostics" });
						continue;
					}

					const rules = lintDirectiveRules(comment.value);
					if (rules === null || rules.length === 0) {
						continue;
					}

					const otherRules = rules.filter((rule) => !typeAssertionRules.has(rule));
					if (otherRules.length === 0) {
						continue;
					}

					context.report({
						node: comment,
						messageId: "lintDisable",
						data: { rules: otherRules.join(", ") },
					});
				}
			},
		};
	},
});
