// Load contributor documentation as context files, equal to "AGENTS.md".
//
// - Every directory from the project root (nearest ancestor holding ".git")
//   down to the working directory is searched, outermost first.  Outside a
//   repository, only the working directory is.
// - In each directory, the first regular file of each chain in CHAINS is used.
// - A file larger than MAX_BYTES is skipped, never truncated, and the rest of
//   its chain is not tried in its place.
// - A file Pi or this extension already loaded under another name (symlink)
//   is not loaded twice.
// - Files are read when the session starts (also /reload, /new, /resume and
//   /fork), as Pi does for its own, so that the system prompt stays stable
//   when they are edited during a session.
// - The first run of a session announces every context file of the system
//   prompt, Pi's own included, and the files skipped for their size.
// - Nothing is loaded under --no-context-files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const CHAINS = [
	["CONTRIBUTING.md", "docs/CONTRIBUTING.md", ".github/CONTRIBUTING.md"],
	["HACKING.md", "HACKING", "DEVELOPMENT.md", "DEVELOPING.md"],
];

const MAX_BYTES = 32 * 1024;

interface Loaded {
	path: string;
	realPath: string;
	content: string;
}

interface Skipped {
	path: string;
	size: number;
}

interface Scan {
	loaded: Loaded[];
	skipped: Skipped[];
}

function realPath(file: string): string {
	try {
		return fs.realpathSync(file);
	} catch {
		return file;
	}
}

function searchDirs(cwd: string): string[] {
	const start = path.resolve(cwd);
	const dirs: string[] = [];
	for (let dir = start; ; dir = path.dirname(dir)) {
		dirs.unshift(dir);
		if (fs.existsSync(path.join(dir, ".git"))) return dirs;
		if (path.dirname(dir) === dir) return [start];
	}
}

// Symlinks are followed.  Directories and dangling symlinks do not count.
function firstFile(dir: string, names: string[]): Skipped | undefined {
	for (const name of names) {
		const file = path.join(dir, name);
		try {
			const stat = fs.statSync(file);
			if (stat.isFile()) return { path: file, size: stat.size };
		} catch {}
	}
	return undefined;
}

function scan(cwd: string): Scan {
	const result: Scan = { loaded: [], skipped: [] };
	const seen = new Set<string>();

	for (const dir of searchDirs(cwd)) {
		for (const chain of CHAINS) {
			const found = firstFile(dir, chain);
			if (!found) continue;

			const real = realPath(found.path);
			if (seen.has(real)) continue;
			seen.add(real);

			if (found.size > MAX_BYTES) {
				result.skipped.push(found);
				continue;
			}

			let content: string;
			try {
				// Pi strips the byte order mark of its context files, and nothing else
				content = fs.readFileSync(found.path, "utf-8").replace(/^\uFEFF/, "");
			} catch {
				continue;
			}
			if (!content.trim()) continue;

			result.loaded.push({ path: found.path, realPath: real, content });
		}
	}
	return result;
}

// As Pi's startup header: relative inside the working directory, "~" inside
// the home directory, absolute otherwise.
function displayPath(cwd: string, file: string): string {
	const relative = path.relative(cwd, file);
	if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) return relative;
	const home = os.homedir();
	if (file.startsWith(home + path.sep)) return `~${file.slice(home.length)}`;
	return file;
}

function announcement(cwd: string, files: string[], skipped: Skipped[]): string | undefined {
	if (files.length === 0 && skipped.length === 0) return undefined;
	const included = files.map((file) => displayPath(cwd, file)).join(", ") || "none";
	if (skipped.length === 0) return `System files: ${included}`;
	const left = skipped.map((file) => `${displayPath(cwd, file.path)} (${Math.ceil(file.size / 1024)} KB)`);
	return `System files: ${included}; skipped: ${left.join(", ")}`;
}

export default function (pi: ExtensionAPI) {
	// Pi does not tell extensions about this flag
	if (process.argv.includes("--no-context-files") || process.argv.includes("-nc")) return;

	let current: Scan | undefined;
	let announced = false;

	pi.on("session_start", async (_event, ctx) => {
		current = scan(ctx.cwd);
		announced = false;
	});

	pi.on("before_agent_start", async (event, ctx) => {
		current ??= scan(ctx.cwd);

		// Pi renders <project_context> from this list, which is rebuilt for
		// every run.  Only here is what Pi itself loaded known.
		const contextFiles = event.systemPromptOptions.contextFiles;
		const present = new Set(contextFiles.map((file) => realPath(file.path)));
		for (const { path, realPath, content } of current.loaded) {
			if (!present.has(realPath)) contextFiles.push({ path, content });
		}

		if (announced) return;
		announced = true;
		const text = announcement(
			ctx.cwd,
			contextFiles.map((file) => file.path),
			current.skipped,
		);
		if (text) ctx.ui.notify(text, "info");
	});
}
