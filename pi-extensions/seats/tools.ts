// The tools of Pi that run commands or change files: `bash`, `powershell`, `edit` and
// `write`.  They run one at a time, and the shells have a default timeout.
//
// Design:
// - Each tool is the definition of Pi with some fields replaced.  Pi still runs the
//   command, truncates the output and displays it.
// - Pi runs all tool calls of a response in order, each to its end before the next one
//   starts, when one of the tools has the `executionMode` "sequential".  A response with
//   other tools only, such as `read`, stays parallel.
// - `defaultActive` is false, so that the rules for the built-in tools decide which ones
//   are active.  By default, Pi can activate a tool of an extension when it is
//   registered, also one that the user disabled, or `powershell` on any system.  At
//   `session_start` it does not, but nothing documents that.
// - Pi has no default timeout, and a command that does not stop blocks the agent.  A
//   `tool_call` handler sets `timeout` when the model gives none, thus the model can
//   still select a different value.  The model knows the default from our description of
//   the parameter.

import {
	createBashToolDefinition,
	createEditToolDefinition,
	createPowerShellToolDefinition,
	createWriteToolDefinition,
	type ExtensionAPI,
	type ExtensionContext,
	isToolCallEventType,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { readSettings } from "./settings.ts";

const DEFAULT_TIMEOUT_SECONDS = 300;

const TIMEOUT = Type.Optional(
	Type.Number({ description: `Timeout in seconds (optional, default ${DEFAULT_TIMEOUT_SECONDS})` }),
);

const SAME = { executionMode: "sequential", defaultActive: false } as const;

// The two shells have the same definition type.
function withTimeout(shell: ReturnType<typeof createBashToolDefinition>) {
	return { ...shell, parameters: Type.Object({ ...shell.parameters.properties, timeout: TIMEOUT }) };
}

// Gives the function to run at each `session_start`, which registers the tools: Pi does
// not give its settings before.
export function prepareTools(pi: ExtensionAPI): (ctx: ExtensionContext) => void {
	pi.on("tool_call", (event) => {
		const shell = isToolCallEventType("bash", event) || isToolCallEventType("powershell", event);
		if (shell && event.input.timeout === undefined) {
			event.input.timeout = DEFAULT_TIMEOUT_SECONDS;
		}
	});

	return (ctx) => {
		const settings = readSettings(ctx);
		// Pi gives these to its own `bash`, and has no such options for `powershell`.
		const options = { commandPrefix: settings.getShellCommandPrefix(), shellPath: settings.getShellPath() };
		pi.registerTool({ ...withTimeout(createBashToolDefinition(ctx.cwd, options)), ...SAME });
		pi.registerTool({ ...withTimeout(createPowerShellToolDefinition(ctx.cwd)), ...SAME });
		pi.registerTool({ ...createEditToolDefinition(ctx.cwd), ...SAME });
		pi.registerTool({ ...createWriteToolDefinition(ctx.cwd), ...SAME });
	};
}
