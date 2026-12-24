import { defineRule } from "@oxlint/plugins";

import type { Context, ESTree, Visitor, VisitorWithHooks } from "@oxlint/plugins";

interface NoOnlyTestsOptions {
	readonly block: ReadonlyArray<string>;
	readonly focus: ReadonlyArray<string>;
	readonly functions: ReadonlyArray<string>;
	readonly fix: boolean;
}

const defaultOptions: NoOnlyTestsOptions = {
	block: [
		"describe",
		"it",
		"context",
		"test",
		"tape",
		"fixture",
		"serial",
		"Feature",
		"Scenario",
		"Given",
		"And",
		"When",
		"Then",
	],
	focus: ["only"],
	functions: [],
	fix: false,
};

const stringList = (value: unknown): ReadonlyArray<string> | undefined =>
	Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;

/** Reads the first options object over the defaults. A missing or `null` entry keeps the default. */
function readOptions(option: unknown): NoOnlyTestsOptions {
	if (typeof option !== "object" || option === null) {
		return defaultOptions;
	}

	const block = "block" in option ? stringList(option.block) : undefined;
	const focus = "focus" in option ? stringList(option.focus) : undefined;
	const functions = "functions" in option ? stringList(option.functions) : undefined;
	const fix = "fix" in option ? Boolean(option.fix) : defaultOptions.fix;

	return {
		block: block ?? defaultOptions.block,
		focus: focus ?? defaultOptions.focus,
		functions: functions ?? defaultOptions.functions,
		fix,
	};
}

/** The node's own name: an identifier, or the non-computed property of a member access. */
function getNodeName(node: ESTree.Node): string | undefined {
	if (node.type === "Identifier") return node.name;
	if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
		return node.property.name;
	}

	return undefined;
}

/** `describe.only(...)` → `["describe", "only"]`, following member objects and call callees. */
function getCallPath(node: ESTree.Node, path: ReadonlyArray<string> = []): ReadonlyArray<string> {
	const nodeName = getNodeName(node);

	if (node.type === "MemberExpression" && nodeName !== undefined) {
		return getCallPath(node.object, [nodeName, ...path]);
	}

	if (node.type === "CallExpression") {
		return getCallPath(node.callee, path);
	}

	if (nodeName !== undefined) return [nodeName, ...path];

	return path;
}

const matchesBlock = (callPath: string, block: string): boolean =>
	// A block ending in `*` matches any call path that starts with the rest of it.
	block.endsWith("*") ? callPath.startsWith(block.replace(/\*$/u, "")) : callPath.startsWith(`${block}.`);

function createOnceVisitors(context: Context): VisitorWithHooks {
	let options = defaultOptions;

	return {
		before() {
			options = readOptions(context.options[0]);
		},
		Identifier(node: ESTree.IdentifierReference) {
			if (options.functions.length > 0 && options.functions.includes(node.name)) {
				context.report({ node, message: `${node.name} not permitted` });
			}

			const parent = node.parent;

			if (parent?.type !== "MemberExpression") return;
			if (!options.focus.includes(node.name)) return;

			const callPath = getCallPath(parent).join(".");

			if (!options.block.some((block) => matchesBlock(callPath, block))) return;

			const [rangeStart, rangeEnd] = node.range;
			const { fix } = options;

			context.report({
				node,
				message: `${callPath} not permitted`,
				...(fix ? { fix: (fixer) => fixer.removeRange([rangeStart - 1, rangeEnd]) } : {}),
			});
		},
	};
}

/** Disallow focused tests such as `describe.only` and `it.only`. Ported from `eslint-plugin-no-only-tests`. */
export const noOnlyTestsRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description: "disallow focused/only tests",
			recommended: true,
			url: "https://github.com/levibuzolic/eslint-plugin-no-only-tests",
		},
		fixable: "code",
		schema: [
			{
				type: "object",
				properties: {
					block: {
						type: "array",
						items: { type: "string" },
						uniqueItems: true,
						default: [...defaultOptions.block],
					},
					focus: {
						type: "array",
						items: { type: "string" },
						uniqueItems: true,
						default: [...defaultOptions.focus],
					},
					functions: {
						type: "array",
						items: { type: "string" },
						uniqueItems: true,
						default: [...defaultOptions.functions],
					},
					fix: {
						type: "boolean",
						default: defaultOptions.fix,
					},
				},
				additionalProperties: false,
			},
		],
	},
	create(context) {
		const { before, after: _after, ...visitor } = createOnceVisitors(context);

		if (typeof before === "function" && before() === false) return {};

		// SAFETY: createOnceVisitors returns only node visitors once the before and after hooks are removed.
		return visitor as Visitor;
	},
	createOnce: createOnceVisitors,
});
