// Tells a mistyped command from a prompt.
//
// Design:
// - Only a "/" and a name, then a space or the end, is a command: a prompt may start
//   with a path, such as "/etc/hosts".
// - `names` must include the prompt templates and the skills, because Pi expands them
//   after the extensions see the input.  Pi runs its built-in commands before that.

// Why `text` must not go to the LLM, or undefined when it may.
export function findProblem(names: readonly string[], text: string): string | undefined {
	// Only reachable by pasting or by inserting ":" or ";" before existing text
	if (/^[:;]/.test(text)) return `Not sent: starts with "${text[0]}"`;
	const name = /^\/([A-Za-z][\w:-]*)(\s|$)/.exec(text)?.[1];
	return name === undefined || names.includes(name) ? undefined : `Unknown command: /${name}`;
}
