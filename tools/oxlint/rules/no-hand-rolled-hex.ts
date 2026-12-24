import { defineRule, type ESTree } from "@oxlint/plugins";

import { isTestFile, unwrapExpression } from "../shared/effect-modules.ts";

const unwrap = (node: ESTree.Expression): ESTree.Expression => {
	let current = unwrapExpression(node);
	while (current.type === "ChainExpression") {
		current = unwrapExpression(current.expression);
	}
	return current;
};

const staticPropertyName = (node: ESTree.MemberExpression): string | null => {
	if (!node.computed) {
		return node.property.type === "Identifier" ? node.property.name : null;
	}
	if (node.property.type === "Literal" && typeof node.property.value === "string") {
		return node.property.value;
	}
	if (node.property.type === "TemplateLiteral" && node.property.expressions.length === 0) {
		return node.property.quasis[0]?.value.cooked ?? node.property.quasis[0]?.value.raw ?? null;
	}
	return null;
};

const stringValue = (node: ESTree.Node | undefined): string | null => {
	if (node === undefined || node.type === "SpreadElement") {
		return null;
	}
	if (node.type === "Literal" && typeof node.value === "string") {
		return node.value;
	}
	if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
		return node.quasis[0]?.value.cooked ?? node.quasis[0]?.value.raw ?? null;
	}
	return null;
};

const isNumberLiteral = (node: ESTree.Node | undefined, value: number): boolean =>
	node?.type === "Literal" && node.value === value;

const isNegativeTwo = (node: ESTree.Node | undefined): boolean =>
	node?.type === "UnaryExpression" && node.operator === "-" && isNumberLiteral(node.argument, 2);

const isMemberCall = (
	node: ESTree.Expression,
	member: string,
): node is ESTree.CallExpression & { readonly callee: ESTree.MemberExpression } => {
	if (node.type !== "CallExpression") {
		return false;
	}
	const callee = unwrap(node.callee);
	return callee.type === "MemberExpression" && staticPropertyName(callee) === member;
};

const isToStringHex = (node: ESTree.Expression): boolean => {
	const value = unwrap(node);
	return isMemberCall(value, "toString") && isNumberLiteral(value.arguments[0], 16);
};

/** Matches `b.toString(16).padStart(2, "0")`. */
const isPadStartHexPair = (node: ESTree.CallExpression): boolean => {
	if (
		!isMemberCall(node, "padStart") ||
		!isNumberLiteral(node.arguments[0], 2) ||
		stringValue(node.arguments[1]) !== "0" ||
		node.callee.object.type === "Super"
	) {
		return false;
	}
	return isToStringHex(node.callee.object);
};

/** Matches `("0" + b.toString(16)).slice(-2)` and `` `0${b.toString(16)}`.slice(-2) ``. */
const isSliceHexPair = (node: ESTree.CallExpression): boolean => {
	if (
		!isMemberCall(node, "slice") ||
		!isNegativeTwo(node.arguments[0]) ||
		node.callee.object.type === "Super"
	) {
		return false;
	}
	const receiver = unwrap(node.callee.object);
	if (receiver.type === "BinaryExpression" && receiver.operator === "+") {
		return stringValue(unwrap(receiver.left)) === "0" && isToStringHex(receiver.right);
	}
	if (receiver.type === "TemplateLiteral" && receiver.expressions.length === 1) {
		const [expr] = receiver.expressions;
		const head = receiver.quasis[0]?.value.cooked ?? receiver.quasis[0]?.value.raw;
		const tail = receiver.quasis[1]?.value.cooked ?? receiver.quasis[1]?.value.raw;
		return head === "0" && tail === "" && expr !== undefined && isToStringHex(expr);
	}
	return false;
};

const isByteToHexPair = (node: ESTree.CallExpression): boolean =>
	isPadStartHexPair(node) || isSliceHexPair(node);

const isMapCallback = (node: ESTree.CallExpression): boolean => {
	let current: ESTree.Node | null = node.parent;
	while (current !== null) {
		if (current.type === "FunctionDeclaration") {
			return false;
		}
		if (current.type === "ArrowFunctionExpression" || current.type === "FunctionExpression") {
			const owner = current.parent;
			return (
				owner?.type === "CallExpression" &&
				isMemberCall(owner, "map") &&
				owner.arguments.includes(current)
			);
		}
		current = current.parent;
	}
	return false;
};

/** Reject hand-rolled byte-to-hex encoding inside `.map(...)` callbacks. */
export const noHandRolledHexRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description: "Encode bytes as hex with `Hex.encode` from `effect/encoding/Hex` instead of mapping `toString(16)`.",
		},
		messages: {
			hex: 'This map hand-rolls hex encoding with `toString(16)` instead of using Effect\'s hex encoder. Every ad-hoc copy is another encoder to keep lowercase, zero-padded to two digits per byte, and consistent across callers. Fix: import `* as Hex from "effect/encoding/Hex"` and call `Hex.encode(bytes)`.',
		},
	},
	create(context) {
		if (isTestFile(context.filename)) {
			return {};
		}

		return {
			CallExpression(node) {
				if (isByteToHexPair(node) && isMapCallback(node)) {
					context.report({ node, messageId: "hex" });
				}
			},
		};
	},
});
