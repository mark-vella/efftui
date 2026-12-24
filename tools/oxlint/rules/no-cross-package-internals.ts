import { dirname, resolve } from "node:path";

import { defineRule } from "@oxlint/plugins";

import { moduleSpecifierVisitors } from "../shared/module-specifiers.ts";
import { installedDirectory, linkedPackage, owningPackage, packageNameOf } from "../shared/workspace-packages.ts";

/** A workspace package is reached by name and through its `exports` map, never by a path into its files. */
export const noCrossPackageInternalsRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Reach another workspace package by its name and its `exports` map." },
	},
	createOnce(context) {
		return moduleSpecifierVisitors((node, specifier) => {
			const directory = dirname(context.filename);

			if (/^\.{1,2}(?:\/|$)/u.test(specifier)) {
				const target = owningPackage(resolve(directory, specifier));

				if (target === undefined || target.directory === owningPackage(directory)?.directory) return;

				context.report({
					node,
					message: `This path leaves the package and reads the files of "${target.name}". Import that package by name, and add what you need to its \`exports\`.`,
				});

				return;
			}

			const name = packageNameOf(specifier);

			if (name === undefined || specifier === name) return;

			const installed = installedDirectory(name, directory);
			const target = installed === undefined ? undefined : linkedPackage(installed);

			if (target === undefined || target.hasExports) return;

			context.report({
				node,
				message: `"${name}" has no \`exports\` map, so its tests and private files can be imported too. Add \`exports\` to its package.json.`,
			});
		});
	},
});
