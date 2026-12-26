import type { Context, ESTree, Options } from "@oxlint/plugins";

type JsonValue = Options[number];

type WrapperNode =
	| ESTree.ParenthesizedExpression
	| ESTree.TSAsExpression
	| ESTree.TSSatisfiesExpression
	| ESTree.TSTypeAssertion
	| ESTree.TSNonNullExpression
	| ESTree.ChainExpression;

function optionValue(options: Readonly<Options> | undefined, key: string): JsonValue | undefined {
	const first = options?.[0];
	if (typeof first !== "object" || first === null || Array.isArray(first)) { return undefined; }
	return first[key];
}

export function numberOption(
	options: Readonly<Options> | undefined,
	key: string,
	fallback: number,
): number {
	const value = optionValue(options, key);
	return typeof value === "number" ? value : fallback;
}

function booleanOption(
	options: Readonly<Options> | undefined,
	key: string,
	fallback: boolean,
): boolean {
	const value = optionValue(options, key);
	return typeof value === "boolean" ? value : fallback;
}

const testFilePattern =
	/(?:^|[\\/])(?:__tests__|__mocks__|test|tests)[\\/]|\.(?:test|spec)\.[cm]?[jt]sx?$/;

function isTestFile(filename: string): boolean {
	return testFilePattern.test(filename);
}

/** Test files follow different size and setup conventions, so rules skip them unless `ignoreTests: false`. */
export function isIgnoredTestFile(context: Context): boolean {
	return booleanOption(context.options, "ignoreTests", true) && isTestFile(context.filename);
}

/** Strip parentheses, TypeScript-only wrappers, and optional-chain wrappers. */
export function unwrap(node: ESTree.Expression): ESTree.Expression {
	let current = node;
	while (
		current.type === "ParenthesizedExpression" ||
		current.type === "TSAsExpression" ||
		current.type === "TSSatisfiesExpression" ||
		current.type === "TSTypeAssertion" ||
		current.type === "TSNonNullExpression" ||
		current.type === "ChainExpression"
	) {
		current = current.expression;
	}
	return current;
}

export function isWrapper(node: ESTree.Node | null): node is WrapperNode {
	return (
		node !== null &&
		(node.type === "ParenthesizedExpression" ||
			node.type === "TSAsExpression" ||
			node.type === "TSSatisfiesExpression" ||
			node.type === "TSTypeAssertion" ||
			node.type === "TSNonNullExpression" ||
			node.type === "ChainExpression")
	);
}

export function truncate(text: string, max = 80): string {
	const compact = text.replace(/\s+/g, " ");
	return compact.length <= max ? compact : `${compact.slice(0, max - 1)}…`;
}
