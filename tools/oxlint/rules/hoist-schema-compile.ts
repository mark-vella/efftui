import {
	defineRule,
	type Context,
	type Definition,
	type ESTree,
	type Reference,
	type Scope,
	type Variable,
} from "@oxlint/plugins";

import { isFunction, isTestFile, unwrapExpression } from "../shared/effect-modules.ts";

const schemaCompilers: ReadonlySet<string> = new Set([
	"asserts",
	"decodeEffect",
	"decodeExit",
	"decodeOption",
	"decodePromise",
	"decodeResult",
	"decodeSync",
	"decodeUnknownEffect",
	"decodeUnknownExit",
	"decodeUnknownOption",
	"decodeUnknownPromise",
	"decodeUnknownResult",
	"decodeUnknownSync",
	"encodeEffect",
	"encodeExit",
	"encodeOption",
	"encodePromise",
	"encodeResult",
	"encodeSync",
	"encodeUnknownEffect",
	"encodeUnknownExit",
	"encodeUnknownOption",
	"encodeUnknownPromise",
	"encodeUnknownResult",
	"encodeUnknownSync",
	"is",
]);

const parserConstructors: ReadonlySet<string> = new Set(["make", "makeEffect", "makeOption"]);

const schemaModules: ReadonlyMap<string, string> = new Map([
	["effect/Schema", "Schema"],
	["effect/SchemaParser", "SchemaParser"],
]);

const schemaBuilderMethods: ReadonlySet<string> = new Set([
	"annotate",
	"annotateKey",
	"check",
	"mapElements",
	"mapFields",
	"mapMembers",
	"pick",
	"pipe",
	"rebuild",
	"transform",
]);

const memoizedProjections: ReadonlySet<string> = new Set([
	"flip",
	"readonlyKey",
	"revealBottom",
	"toEncoded",
	"toType",
]);

const literalConstructors: ReadonlySet<string> = new Set([
	"Literals",
	"Struct",
	"TaggedStruct",
	"Tuple",
	"Union",
]);

const pipeModules: ReadonlySet<string> = new Set(["effect", "effect/Function"]);

const nestedNamespaces: ReadonlySet<string> = new Set(["Effect", "Function", "Schema", "SchemaParser"]);

interface ImportIdentity {
	readonly module: string;
	readonly name: string | null;
}

interface SchemaMember {
	readonly name: string;
	readonly namespace: string;
}

const unwrap = (node: ESTree.Expression): ESTree.Expression => {
	let current = unwrapExpression(node);
	while (current.type === "ChainExpression") {
		current = unwrapExpression(current.expression);
	}
	return current;
};

const stringValue = (node: ESTree.Expression): string | null => {
	const expression = unwrap(node);
	if (expression.type === "Literal" && typeof expression.value === "string") {
		return expression.value;
	}
	if (expression.type === "TemplateLiteral" && expression.expressions.length === 0) {
		return expression.quasis[0]?.value.cooked ?? expression.quasis[0]?.value.raw ?? null;
	}
	return null;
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

const staticPropertyKeyName = (
	node: ESTree.ObjectProperty | ESTree.ObjectMethodProperty | ESTree.BindingProperty,
): string | null => {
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

const importedName = (specifier: ESTree.ImportSpecifier): string =>
	specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;

const variableOf = (name: string, scope: Scope | null): Variable | undefined => {
	let current = scope;
	while (current !== null) {
		const variable = current.set.get(name);
		if (variable !== undefined) {
			return variable;
		}
		current = current.upper;
	}
	return undefined;
};

const isStableVariable = (variable: Variable): boolean =>
	variable.references.every((reference) => !reference.isWrite() || reference.init);

const isCallTimeVariable = (variable: Variable): boolean => {
	const owner = variable.scope.variableScope.type;
	return owner !== "module" && owner !== "global";
};

const isWithin = (inner: ESTree.Node, outer: ESTree.Node): boolean =>
	inner.range[0] >= outer.range[0] && inner.range[1] <= outer.range[1];

const importBindingIdentity = (definition: Definition): ImportIdentity | null => {
	const { parent } = definition.node;
	if (definition.type !== "ImportBinding" || parent?.type !== "ImportDeclaration") {
		return null;
	}
	const module = stringValue(parent.source);
	if (module === null) {
		return null;
	}
	return {
		module,
		name: definition.node.type === "ImportSpecifier" ? importedName(definition.node) : null,
	};
};

const importIdentity = (
	expression: ESTree.Expression,
	scope: Scope | null,
	context: Context,
	seen = new Set<Definition["node"]>(),
): ImportIdentity | null => {
	const value = unwrap(expression);

	if (value.type === "AwaitExpression") {
		return importIdentity(value.argument, scope, context, seen);
	}

	if (value.type === "ImportExpression") {
		const module = stringValue(value.source);
		return module === null ? null : { module, name: null };
	}

	if (value.type === "Identifier") {
		const variable = variableOf(value.name, scope);
		if (variable === undefined) {
			return null;
		}
		const [definition] = variable.defs;
		if (definition === undefined || seen.has(definition.node)) {
			return null;
		}
		seen.add(definition.node);

		const imported = importBindingIdentity(definition);
		if (imported !== null) {
			return imported;
		}

		if (
			definition.type !== "Variable" ||
			definition.node.type !== "VariableDeclarator" ||
			!isStableVariable(variable) ||
			definition.node.init === null
		) {
			return null;
		}

		const initializer = definition.node.init;
		const declarationScope = context.sourceCode.getScope(definition.node);

		if (definition.node.id.type === "ObjectPattern") {
			const property = definition.node.id.properties.find(
				(item): item is ESTree.BindingProperty =>
					item.type === "Property" &&
					item.value.type === "Identifier" &&
					item.value.name === value.name,
			);
			if (property === undefined) {
				return null;
			}
			const key = staticPropertyKeyName(property);
			const namespace = importIdentity(initializer, declarationScope, context, seen);
			if (
				namespace === null ||
				(namespace.name !== null && !nestedNamespaces.has(namespace.name)) ||
				key === null
			) {
				return null;
			}
			return {
				module: namespace.name === null ? namespace.module : `${namespace.module}/${namespace.name}`,
				name: key,
			};
		}

		return importIdentity(initializer, declarationScope, context, seen);
	}

	if (value.type === "MemberExpression") {
		const object = importIdentity(value.object, scope, context, seen);
		const name = staticPropertyName(value);
		if (object === null || (object.name !== null && !nestedNamespaces.has(object.name)) || name === null) {
			return null;
		}
		return {
			module:
				object.name === null || object.name === "Effect"
					? object.module
					: `${object.module}/${object.name}`,
			name,
		};
	}

	return null;
};

/** Reject compiling schemas built inside a function body instead of hoisting them to module scope. */
export const hoistSchemaCompileRule = defineRule({
	meta: {
		type: "suggestion",
		docs: {
			description:
				"Disallow compiling a Schema built or derived inside a function body when it does not depend on call-time values, so Effect's per-AST parser cache is reused.",
		},
		messages: {
			asserts:
				"This `{{call}}` checks against a schema built inside a function body. Effect caches compiled parsers per schema AST, so building a fresh schema on each call misses the cache and recompiles on every invocation. Fix: hoist the schema to a module-level `const` and pass it directly, for example `Schema.asserts(Body, input)`.",
			derived:
				"This `{{call}}` compiles a schema derived inside a function body. Effect caches compiled parsers per schema AST, so deriving a fresh schema on each call misses the cache and recompiles on every invocation. Fix: hoist the derived schema and its compiled function to a module-level `const`, for example `const decodeBody = Schema.decodeUnknownSync(Schema.fromJsonString(Body))`.",
			literal:
				"This `{{call}}` compiles a schema literal built inside a function body. Every call allocates a new schema tree and misses Effect's per-AST parser cache, recompiling the full parser on every invocation. Fix: hoist the schema literal and its compiled function to module-level constants, for example `const decodeBody = Schema.decodeUnknownSync(Body)`.",
		},
	},
	create(context) {
		if (isTestFile(context.filename)) {
			return {};
		}

		const purity = new Map<ESTree.Node, boolean>();
		const active = new Set<ESTree.Node>();

		const schemaMember = (callee: ESTree.Expression, scope: Scope): SchemaMember | null => {
			const identity = importIdentity(unwrap(callee), scope, context);
			const namespace = identity === null ? undefined : schemaModules.get(identity.module);
			if (identity === null || identity.name === null || namespace === undefined) {
				return null;
			}
			return { name: identity.name, namespace };
		};

		const isPipeCall = (callee: ESTree.Expression, scope: Scope): boolean => {
			const identity = importIdentity(unwrap(callee), scope, context);
			return identity?.name === "pipe" && pipeModules.has(identity.module);
		};

		const referencesIn = (node: ESTree.Node): readonly Reference[] => {
			const within = (scope: Scope): Reference[] => [
				...scope.references.filter(({ identifier }) => isWithin(identifier, node)),
				...scope.childScopes.flatMap(within),
			];
			return within(context.sourceCode.getScope(node));
		};

		const usesReceiver = (node: ESTree.Node): boolean =>
			context.sourceCode
				.getTokens(node)
				.some(({ type, value }) => type === "Keyword" && (value === "this" || value === "super"));

		const localSchema = (variable: Variable): ESTree.Expression | null => {
			const [definition] = variable.defs;
			if (
				variable.defs.length !== 1 ||
				definition?.type !== "Variable" ||
				definition.node.type !== "VariableDeclarator" ||
				definition.node.id.type !== "Identifier" ||
				definition.node.init === null ||
				!isStableVariable(variable)
			) {
				return null;
			}
			const init = unwrap(definition.node.init);
			return builtSchema(init) === null ? null : init;
		};

		const isPureLocal = (variable: Variable): boolean => {
			const local = localSchema(variable);
			if (local === null || active.has(local)) {
				return false;
			}
			const known = purity.get(local);
			if (known !== undefined) {
				return known;
			}
			active.add(local);
			const pure = !dependsOnCallTime(local);
			active.delete(local);
			purity.set(local, pure);
			return pure;
		};

		const dependsOnCallTime = (node: ESTree.Expression): boolean =>
			usesReceiver(node) ||
			referencesIn(node).some(({ resolved }) => {
				if (resolved === null || !isCallTimeVariable(resolved)) {
					return false;
				}
				if (
					resolved.identifiers.length > 0 &&
					resolved.identifiers.every((identifier) => isWithin(identifier, node))
				) {
					return false;
				}
				return !isPureLocal(resolved);
			});

		const builtSchema = (node: ESTree.Expression): ESTree.Expression | null => {
			const value = unwrap(node);

			if (value.type === "Identifier") {
				const variable = variableOf(value.name, context.sourceCode.getScope(value));
				return variable !== undefined && isCallTimeVariable(variable) && localSchema(variable) !== null
					? value
					: null;
			}

			if (value.type !== "CallExpression") {
				return null;
			}

			const scope = context.sourceCode.getScope(value);
			const callee = unwrap(value.callee);
			const member = schemaMember(callee, scope);

			if (member !== null && memoizedProjections.has(member.name)) {
				const [inner] = value.arguments;
				return inner === undefined || inner.type === "SpreadElement" ? null : builtSchema(inner);
			}

			if (member !== null || isPipeCall(callee, scope)) {
				return value;
			}

			return callee.type === "MemberExpression" && schemaBuilderMethods.has(staticPropertyName(callee) ?? "")
				? value
				: null;
		};

		const perCallSchema = (
			argument: ESTree.CallExpression["arguments"][number] | ESTree.MemberExpression["object"] | undefined,
		): ESTree.Expression | null => {
			if (argument === undefined || argument.type === "SpreadElement" || argument.type === "Super") {
				return null;
			}
			const value = unwrap(argument);
			const built = builtSchema(value);
			if (built === null) {
				return null;
			}
			if (built.type !== "Identifier") {
				return dependsOnCallTime(built) ? null : built;
			}
			const variable = variableOf(built.name, context.sourceCode.getScope(built));
			return variable !== undefined && isPureLocal(variable) ? localSchema(variable) : null;
		};

		const hasSchemaLiteral = (node: ESTree.CallExpression["arguments"][number]): boolean => {
			if (node.type === "SpreadElement") {
				return hasSchemaLiteral(node.argument);
			}
			if (node.type === "Literal" || node.type === "Identifier" || isFunction(node)) {
				return false;
			}
			const value = unwrap(node);
			if (value.type === "MemberExpression") {
				return value.object.type !== "Super" && hasSchemaLiteral(value.object);
			}
			if (value.type === "ObjectExpression") {
				return value.properties.some((property) =>
					property.type === "Property" ? hasSchemaLiteral(property.value) : hasSchemaLiteral(property),
				);
			}
			if (value.type === "ArrayExpression") {
				return value.elements.some((element) => element !== null && hasSchemaLiteral(element));
			}
			if (value.type !== "CallExpression") {
				return false;
			}

			const member = schemaMember(value.callee, context.sourceCode.getScope(value));
			if (
				member !== null &&
				literalConstructors.has(member.name) &&
				value.arguments.some((item) => {
					const inner = item.type === "SpreadElement" ? item : unwrap(item);
					return inner.type === "ObjectExpression" || inner.type === "ArrayExpression";
				})
			) {
				return true;
			}

			return (
				(value.callee.type !== "Super" && hasSchemaLiteral(value.callee)) ||
				value.arguments.some(hasSchemaLiteral)
			);
		};

		const isInsideFunction = (node: ESTree.Node): boolean => {
			for (let current: ESTree.Node | null = node.parent; current !== null; current = current.parent) {
				if (isFunction(current)) {
					return true;
				}
			}
			return false;
		};

		const report = (
			node: ESTree.CallExpression,
			call: string,
			method: string,
			schema: ESTree.Expression,
		): void => {
			let messageId: "asserts" | "derived" | "literal" = "derived";
			if (method === "asserts") {
				messageId = "asserts";
			} else if (hasSchemaLiteral(schema)) {
				messageId = "literal";
			}
			context.report({ node, messageId, data: { call } });
		};

		return {
			CallExpression(node) {
				if (!isInsideFunction(node)) {
					return;
				}

				const scope = context.sourceCode.getScope(node);
				const callee = unwrap(node.callee);
				const member = schemaMember(callee, scope);

				if (
					member !== null &&
					(schemaCompilers.has(member.name) ||
						(member.namespace === "SchemaParser" && parserConstructors.has(member.name)))
				) {
					const schema = perCallSchema(node.arguments[0]);
					if (schema !== null) {
						report(node, `${member.namespace}.${member.name}`, member.name, schema);
					}
					return;
				}

				const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : null;
				if (callee.type !== "MemberExpression" || method === null || !parserConstructors.has(method)) {
					return;
				}

				const schema = perCallSchema(callee.object);
				if (schema !== null) {
					report(node, `schema.${method}`, method, schema);
				}
			},
		};
	},
});
