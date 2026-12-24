import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

/** `useEffect(...)` → `"useEffect"`, `React.useEffect(...)` → `"React.useEffect"`, anything else → `null`. */
function calleeName(callee: ESTree.Expression | ESTree.Super): string | null {
	if (callee.type === "Identifier") return callee.name;
	if (
		callee.type === "MemberExpression" &&
		callee.object.type === "Identifier" &&
		callee.property.type === "Identifier"
	) {
		return `${callee.object.name}.${callee.property.name}`;
	}

	return null;
}

/** Require a dependency array on `useEffect` calls imported from `react`. Ported from `@nkzw/eslint-plugin`. */
export const requireUseEffectArgumentsRule = defineRule({
	meta: {
		type: "problem",
		hasSuggestions: false,
	},
	create(context) {
		const useEffectNames = new Set<string>();

		return {
			CallExpression(node) {
				const name = calleeName(node.callee);

				if (name !== null && useEffectNames.has(name) && node.arguments.length < 2) {
					context.report({
						message: `${name} must be called with a second argument (dependency array).`,
						node,
					});
				}
			},

			ImportDeclaration(node) {
				if (node.source.value !== "react") return;

				for (const specifier of node.specifiers) {
					if (
						specifier.type === "ImportSpecifier" &&
						specifier.imported.type === "Identifier" &&
						specifier.imported.name === "useEffect"
					) {
						useEffectNames.add(specifier.local.name);
					} else if (specifier.type === "ImportDefaultSpecifier") {
						useEffectNames.add(`${specifier.local.name}.useEffect`);
					}
				}
			},
		};
	},
});
