import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins";

import { isTestFile, resolveIdentifier, unwrapExpression } from "../shared/effect-modules.ts";

const taggedErrorFactories: ReadonlySet<string> = new Set(["TaggedError"]);
const fixedTextSchemas: ReadonlySet<string> = new Set(["Literal"]);
const fieldStructSchemas: ReadonlySet<string> = new Set(["Struct"]);

const unwrap = (node: ESTree.Expression): ESTree.Expression => {
	let current = unwrapExpression(node);
	while (current.type === "ChainExpression") {
		current = unwrapExpression(current.expression);
	}
	return current;
};

const importedName = (specifier: ESTree.ImportSpecifier): string =>
	specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;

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

const staticPropertyKeyName = (node: ESTree.ObjectProperty | ESTree.ObjectMethodProperty | ESTree.BindingProperty): string | null => {
	if (!node.computed && node.key.type === "Identifier") {
		return node.key.name;
	}
	if (node.key.type === "Literal" && typeof node.key.value === "string") {
		return node.key.value;
	}
	if (node.key.type === "TemplateLiteral" && node.key.expressions.length === 0) {
		return node.key.quasis[0]?.value.cooked ?? node.key.quasis[0]?.value.raw ?? null;
	}
	return null;
};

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

/** Whether `identifier` still resolves to an import binding rather than a local shadow. */
const isImportedBinding = (
	sourceCode: SourceCode,
	identifier: ESTree.Node & { readonly name: string },
): boolean => {
	const variable = resolveIdentifier(sourceCode, identifier);
	return variable === null || variable.defs.length === 0 || variable.defs[0]?.type === "ImportBinding";
};

/** Reject `Schema.TaggedError` definitions whose sole field is a non-literal `message`. */
export const taggedErrorNoMessageOnlyRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Give each failure reason its own Schema.TaggedError with typed fields instead of a single free-form message string.",
		},
		messages: {
			messageOnly:
				"This tagged error carries only a free-form `message` string. Callers and tests can tell its reasons apart only by reading prose, and its type cannot list them. Fix: give each reason its own `Schema.TaggedError` with typed fields (constructed with `.make(...)`) and format prose in `get message()`, or pin fixed text with `Schema.Literal(TEXT)`.",
		},
	},
	create(context) {
		if (isTestFile(context.filename)) {
			return {};
		}

		const schemaNamespaces = new Set<string>();
		const functionNamespaces = new Set<string>();
		const directTaggedErrors = new Set<string>();
		const directFixedText = new Set<string>();
		const directStructs = new Set<string>();
		const directPipes = new Set<string>();

		for (const statement of context.sourceCode.ast.body) {
			if (statement.type !== "ImportDeclaration") {
				continue;
			}
			const source = statement.source.value;
			for (const specifier of statement.specifiers) {
				if (source === "effect" && specifier.type === "ImportSpecifier") {
					const imported = importedName(specifier);
					if (imported === "Schema") {
						schemaNamespaces.add(specifier.local.name);
					} else if (imported === "Function") {
						functionNamespaces.add(specifier.local.name);
					} else if (imported === "pipe") {
						directPipes.add(specifier.local.name);
					}
					continue;
				}

				if (source === "effect/Schema") {
					if (specifier.type === "ImportNamespaceSpecifier" || specifier.type === "ImportDefaultSpecifier") {
						schemaNamespaces.add(specifier.local.name);
					} else if (specifier.type === "ImportSpecifier") {
						const imported = importedName(specifier);
						if (taggedErrorFactories.has(imported)) {
							directTaggedErrors.add(specifier.local.name);
						}
						if (fixedTextSchemas.has(imported)) {
							directFixedText.add(specifier.local.name);
						}
						if (fieldStructSchemas.has(imported)) {
							directStructs.add(specifier.local.name);
						}
					}
					continue;
				}

				if (source === "effect/Function") {
					if (specifier.type === "ImportNamespaceSpecifier" || specifier.type === "ImportDefaultSpecifier") {
						functionNamespaces.add(specifier.local.name);
					} else if (specifier.type === "ImportSpecifier" && importedName(specifier) === "pipe") {
						directPipes.add(specifier.local.name);
					}
				}
			}
		}

		if (schemaNamespaces.size === 0 && directTaggedErrors.size === 0) {
			return {};
		}

		const isNamespaceMember = (
			callee: ESTree.Expression,
			namespaces: ReadonlySet<string>,
			names: ReadonlySet<string>,
		): boolean => {
			if (
				callee.type !== "MemberExpression" ||
				callee.object.type !== "Identifier" ||
				!namespaces.has(callee.object.name) ||
				!isImportedBinding(context.sourceCode, callee.object)
			) {
				return false;
			}
			const name = staticPropertyName(callee);
			return name !== null && names.has(name);
		};

		const isDirectImport = (callee: ESTree.Expression, names: ReadonlySet<string>): boolean =>
			callee.type === "Identifier" && names.has(callee.name) && isImportedBinding(context.sourceCode, callee);

		const isSchemaCall = (
			node: ESTree.Expression,
			names: ReadonlySet<string>,
			direct: ReadonlySet<string>,
		): boolean => {
			if (node.type !== "CallExpression") {
				return false;
			}
			const callee = unwrap(node.callee);
			return isDirectImport(callee, direct) || isNamespaceMember(callee, schemaNamespaces, names);
		};

		const pipeNames: ReadonlySet<string> = new Set(["pipe"]);

		const isPipeCall = (node: ESTree.CallExpression): boolean => {
			const callee = unwrap(node.callee);
			return isDirectImport(callee, directPipes) || isNamespaceMember(callee, functionNamespaces, pipeNames);
		};

		const isFixedText = (node: ESTree.Expression): boolean => {
			const value = unwrap(node);

			if (
				value.type === "CallExpression" &&
				(isMemberCall(value, "annotate") || isMemberCall(value, "pipe")) &&
				value.callee.object.type !== "Super"
			) {
				return isFixedText(value.callee.object);
			}

			if (value.type === "CallExpression" && isPipeCall(value)) {
				const [first] = value.arguments;
				return first !== undefined && first.type !== "SpreadElement" && isFixedText(first);
			}

			return isSchemaCall(value, fixedTextSchemas, directFixedText);
		};

		const fieldsOf = (
			node: ESTree.CallExpression["arguments"][number] | undefined,
		): ESTree.ObjectExpression | null => {
			if (node === undefined || node.type === "SpreadElement") {
				return null;
			}
			const fields = unwrap(node);
			if (fields.type === "ObjectExpression") {
				return fields;
			}
			if (fields.type === "CallExpression" && isSchemaCall(fields, fieldStructSchemas, directStructs)) {
				const [inner] = fields.arguments;
				if (inner === undefined || inner.type === "SpreadElement") {
					return null;
				}
				const unwrapped = unwrap(inner);
				return unwrapped.type === "ObjectExpression" ? unwrapped : null;
			}
			return null;
		};

		const messageOnlyField = (
			argument: ESTree.CallExpression["arguments"][number] | undefined,
		): ESTree.ObjectProperty | ESTree.ObjectMethodProperty | null => {
			const node = fieldsOf(argument);
			if (node === null || node.properties.length !== 1) {
				return null;
			}
			const [field] = node.properties;
			if (field?.type !== "Property" || staticPropertyKeyName(field) !== "message") {
				return null;
			}
			return isFixedText(field.value) ? null : field;
		};

		return {
			CallExpression(node) {
				const factory = unwrap(node.callee);
				if (factory.type !== "CallExpression") {
					return;
				}
				const callee = unwrap(factory.callee);
				const isTaggedError =
					isDirectImport(callee, directTaggedErrors) ||
					isNamespaceMember(callee, schemaNamespaces, taggedErrorFactories);

				if (!isTaggedError) {
					return;
				}

				const field = messageOnlyField(node.arguments[1]);
				if (field !== null) {
					context.report({ node: field, messageId: "messageOnly" });
				}
			},
		};
	},
});
