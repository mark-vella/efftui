/** Every place a file names another module: imports, re-exports, `import()`, and `import("...")` types. */
import type { ESTree, VisitorWithHooks } from "@oxlint/plugins";

type Check = (source: ESTree.Node, specifier: string) => void;

export function moduleSpecifierVisitors(check: Check): VisitorWithHooks {
	const visit = (source: ESTree.Node | null | undefined) => {
		if (source?.type === "Literal" && typeof source.value === "string") check(source, source.value);
		if (source?.type === "TemplateLiteral" && source.expressions.length === 0) {
			check(source, source.quasis[0]?.value.cooked ?? "");
		}
	};

	return {
		ExportAllDeclaration: (node) => visit(node.source),
		ExportNamedDeclaration: (node) => visit(node.source),
		ImportDeclaration: (node) => visit(node.source),
		ImportExpression: (node) => visit(node.source),
		TSImportType: (node) => visit(node.source),
	};
}
