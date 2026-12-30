// Give the `bash` and `powershell` tools a default timeout, because Pi has
// none and a command that does not stop blocks the agent.
//
// Design decisions:
// - A `tool_call` handler sets `timeout` when the model gives none, thus the
//   model can still select a different value.
// - The model must know the default. We replace "no default timeout" in the
//   description of the `timeout` parameter and change no other text.
// - We change the schema object of Pi in place. The two tools share it. An
//   override with `registerTool` would have to copy the options that Pi gives
//   to its built-in tools, and would make `powershell` active on all systems.
// - That schema object is internal to Pi, thus we fail fast: the extension
//   does not load when the text is not there, and it reports an error at
//   session start when a shell tool does not show the new text.
import { createBashToolDefinition, isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const DEFAULT_TIMEOUT_SECONDS = 300;
const SHELL_TOOLS = ["bash", "powershell"];
const OUR_TEXT = `default ${DEFAULT_TIMEOUT_SECONDS}`;
// The second alternative is our text from before a `/reload`, which loads this module again but not Pi
const PI_TEXT = /no default timeout|default \d+/;

function describeDefault(): void {
	const timeout = createBashToolDefinition(process.cwd()).parameters.properties.timeout;
	if (!("description" in timeout) || typeof timeout.description !== "string" || !PI_TEXT.test(timeout.description))
		throw new Error(`bash-timeout: no known timeout description in Pi: ${JSON.stringify(timeout)}`);
	timeout.description = timeout.description.replace(PI_TEXT, OUR_TEXT);
}

export default function (pi: ExtensionAPI) {
	describeDefault();

	pi.on("session_start", () => {
		const stale = pi
			.getAllTools()
			.filter((t) => SHELL_TOOLS.includes(t.name) && !JSON.stringify(t.parameters).includes(OUR_TEXT))
			.map((t) => t.name);
		if (stale.length > 0) throw new Error(`bash-timeout: the model does not see "${OUR_TEXT}" for: ${stale.join(", ")}`);
	});

	pi.on("tool_call", (event) => {
		const shell = isToolCallEventType("bash", event) || isToolCallEventType("powershell", event);
		if (shell && event.input.timeout === undefined) event.input.timeout = DEFAULT_TIMEOUT_SECONDS;
	});
}
