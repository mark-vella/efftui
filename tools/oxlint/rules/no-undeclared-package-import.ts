import { isBuiltin } from "node:module";
import { dirname } from "node:path";

import { defineRule } from "@oxlint/plugins";

import { moduleSpecifierVisitors } from "../shared/module-specifiers.ts";
import { installedDirectory, owningPackage, packageNameOf } from "../shared/workspace-packages.ts";

/** A package that only the workspace root declares still resolves. This rule asks for the declaration. */
export const noUndeclaredPackageImportRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Declare every imported package in the package.json of the package that imports it." },
	},
	createOnce(context) {
		return moduleSpecifierVisitors((node, specifier) => {
			const name = packageNameOf(specifier);

			if (name === undefined || isBuiltin(specifier)) return;

			const directory = dirname(context.filename);
			const owner = owningPackage(directory);

			if (owner === undefined || owner.name === name || owner.declared.has(name)) return;
			// Nothing installed under this name: a `paths` alias, or an import the compiler already reports.
			if (installedDirectory(name, directory) === undefined) return;

			context.report({
				node,
				message: `"${owner.name}" imports "${name}" without declaring it. Add it to that package.json; it resolves today only because another package installs it.`,
			});
		});
	},
});
