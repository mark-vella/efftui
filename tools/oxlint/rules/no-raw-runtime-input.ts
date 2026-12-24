import * as Option from "effect/Option";

import { defineRule } from "@oxlint/plugins";

import type { ESTree, Variable } from "@oxlint/plugins";

import { staticMemberName } from "../shared/effect-rules/_global-values.ts";

const replacements = new Map([
	["performance.now", "`Clock.monotonicTimeNanos`"],
	["process.hrtime", "`Clock.monotonicTimeNanos`"],
	["crypto.getRandomValues", "`SecureRandom`"],
]);

const globalObjects = new Set(["globalThis", "global", "window", "self"]);

/** Node modules that hand out the same object under an import. */
const nodeModules = new Set(["node:perf_hooks", "perf_hooks", "node:crypto", "crypto", "node:process", "process"]);

type FindVariable = (node: ESTree.IdentifierReference) => Variable | undefined;

/** The global a bare name stands for: the global itself, or an import of it from Node. */
function resolveName(node: ESTree.IdentifierReference, find: FindVariable): string | undefined {
	const definition = find(node)?.defs[0];

	if (definition === undefined) return node.name;

	const { node: binding, parent } = definition;

	if (parent?.type !== "ImportDeclaration" || !nodeModules.has(parent.source.value)) return undefined;
	if (binding.type !== "ImportSpecifier") return parent.source.value.replace("node:", "");

	return binding.imported.type === "Identifier" ? binding.imported.name : undefined;
}

/** `performance`, or `globalThis.performance`. */
function globalName(node: ESTree.Node, find: FindVariable): string | undefined {
	if (node.type === "Identifier") return resolveName(node, find);
	if (node.type !== "MemberExpression" || node.object.type !== "Identifier") return undefined;
	if (!globalObjects.has(node.object.name) || find(node.object) !== undefined) return undefined;

	return Option.getOrUndefined(staticMemberName(node));
}

/**
 * The clock and random reads that no `@effect/language-service` diagnostic covers.
 * `globalDate`, `globalRandom`, and `cryptoRandomUUID` own the rest.
 */
export const noRawRuntimeInputRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Read time and random bytes through an Effect service, so a test can supply them." },
	},
	createOnce(context) {
		const find: FindVariable = (node) => {
			for (let scope = context.sourceCode.getScope(node); ; scope = scope.upper) {
				const variable = scope.set.get(node.name);

				if (variable !== undefined && variable.defs.length > 0) return variable;
				if (scope.upper === null) return undefined;
			}
		};

		return {
			MemberExpression(node) {
				const member = Option.getOrUndefined(staticMemberName(node));
				const owner = globalName(node.object, find);
				const replacement = replacements.get(`${owner}.${member}`);

				if (replacement === undefined) return;

				context.report({
					node,
					message: `\`${owner}.${member}\` cannot be replaced in a test. Use ${replacement}.`,
				});
			},
		};
	},
});
