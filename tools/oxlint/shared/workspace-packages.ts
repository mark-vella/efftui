/** Which workspace package owns a file, and what that package declares. Read from `package.json` files on disk. */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

export interface WorkspacePackage {
	readonly directory: string;
	readonly declared: ReadonlySet<string>;
	readonly hasExports: boolean;
	readonly name: string;
}

const dependencyFields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

interface CachedPackage {
	readonly modified: number;
	readonly value: WorkspacePackage | undefined;
}

/** Parsed manifests by path. The modified time keeps a long-lived editor server correct after an edit. */
const manifests = new Map<string, CachedPackage>();

function parseManifest(path: string): WorkspacePackage | undefined {
	const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));

	// A manifest with no name only marks a module type. It is not a package.
	if (typeof manifest !== "object" || manifest === null) return undefined;
	if (!("name" in manifest) || typeof manifest.name !== "string") return undefined;

	const declared = new Set<string>();

	for (const [field, entries] of Object.entries(manifest)) {
		if (!dependencyFields.includes(field) || typeof entries !== "object" || entries === null) continue;
		for (const name of Object.keys(entries)) declared.add(name);
	}

	return { declared, directory: dirname(path), hasExports: "exports" in manifest, name: manifest.name };
}

function readManifest(directory: string): WorkspacePackage | undefined {
	const path = join(directory, "package.json");
	const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;

	if (modified === undefined) return undefined;

	const cached = manifests.get(path);

	if (cached?.modified === modified) return cached.value;

	const value = parseManifest(path);

	manifests.set(path, { modified, value });

	return value;
}

/** The nearest named package at or above `directory`. The directory does not have to exist. */
export function owningPackage(directory: string): WorkspacePackage | undefined {
	for (let current = directory; ; current = dirname(current)) {
		const found = readManifest(current);

		if (found !== undefined) return found;
		if (dirname(current) === current) return undefined;
	}
}

/** `@scope/name/sub` → `@scope/name`. `undefined` for a path, a `#` import, or a `node:`-style URL. */
export function packageNameOf(specifier: string): string | undefined {
	if (/^(?:[./#]|$)/u.test(specifier) || specifier.includes(":")) return undefined;

	const [first = "", second] = specifier.split("/");

	if (!first.startsWith("@")) return first;

	return first.length > 1 && second !== undefined && second.length > 0 ? `${first}/${second}` : undefined;
}

/** The directory Node resolves `name` to from `directory`, with links followed. */
export function installedDirectory(name: string, directory: string): string | undefined {
	for (let current = directory; ; current = dirname(current)) {
		const candidate = join(current, "node_modules", name);

		if (existsSync(candidate)) return realpathSync(candidate);
		if (dirname(current) === current) return undefined;
	}
}

/** The package at `directory` when it is a linked workspace package, not an installed one. */
export function linkedPackage(directory: string): WorkspacePackage | undefined {
	return /[\\/]node_modules[\\/]/u.test(directory) ? undefined : readManifest(directory);
}
