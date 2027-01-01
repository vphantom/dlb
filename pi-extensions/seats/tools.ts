// The tools of Pi that run commands or change files: `bash`, `powershell`, `edit` and
// `write`.  They run one at a time, and the shells have a default timeout.
//
// Design, one at a time:
// - Pi runs all tool calls of a response in order, each to its end before the next one
//   starts, when one of the tools has the `executionMode` "sequential".  A response with
//   other tools only, such as `read`, stays parallel.
// - Pi makes a tool of an extension active when it is registered, also when the user
//   disabled the built-in tool of the same name, or on a system without PowerShell.
//   With `defaultActive` false, the rules for the built-in tools apply instead.
// - The shells do not get the settings `shellPath` and `shellCommandPrefix` of Pi.
//
// Design, timeout:
// - Pi has no default, and a command that does not stop blocks the agent.
// - A `tool_call` handler sets `timeout` when the model gives none, thus the model can
//   still select a different value.
// - The model must know the default.  We replace "no default timeout" in the description
//   of the parameter, in the schema object of Pi, which the two shells share.
// - That object is internal to Pi, thus we fail fast: the extension does not load when
//   the text is not there, and `checkTools` throws when a shell does not show the new text.

import {
	createBashToolDefinition,
	createEditToolDefinition,
	createPowerShellToolDefinition,
	createWriteToolDefinition,
	type ExtensionAPI,
	isToolCallEventType,
} from "@earendil-works/pi-coding-agent";

const DEFAULT_TIMEOUT_SECONDS = 300;
const SHELL_TOOLS = ["bash", "powershell"];
const OUR_TEXT = `default ${DEFAULT_TIMEOUT_SECONDS}`;
// The second alternative is our text from before a `/reload`, which loads this module again but not Pi.
const PI_TEXT = /no default timeout|default \d+/;

function describeDefault(): void {
	const timeout = createBashToolDefinition(process.cwd()).parameters.properties.timeout;
	if (!("description" in timeout) || typeof timeout.description !== "string" || !PI_TEXT.test(timeout.description)) {
		throw new Error(`No known timeout description in Pi: ${JSON.stringify(timeout)}`);
	}
	timeout.description = timeout.description.replace(PI_TEXT, OUR_TEXT);
}

export function registerTools(pi: ExtensionAPI): void {
	describeDefault();

	const cwd = process.cwd();
	const same = { executionMode: "sequential", defaultActive: false } as const;
	pi.registerTool({ ...createBashToolDefinition(cwd), ...same });
	pi.registerTool({ ...createPowerShellToolDefinition(cwd), ...same });
	pi.registerTool({ ...createEditToolDefinition(cwd), ...same });
	pi.registerTool({ ...createWriteToolDefinition(cwd), ...same });

	pi.on("tool_call", (event) => {
		const shell = isToolCallEventType("bash", event) || isToolCallEventType("powershell", event);
		if (shell && event.input.timeout === undefined) {
			event.input.timeout = DEFAULT_TIMEOUT_SECONDS;
		}
	});
}

// To run at `session_start`: Pi does not give its tools before.
export function checkTools(pi: ExtensionAPI): void {
	const stale = pi
		.getAllTools()
		.filter((t) => SHELL_TOOLS.includes(t.name) && !JSON.stringify(t.parameters).includes(OUR_TEXT))
		.map((t) => t.name);
	if (stale.length > 0) {
		throw new Error(`The model does not see "${OUR_TEXT}" for: ${stale.join(", ")}`);
	}
}
