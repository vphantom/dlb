/**
 * Runs tool calls one at a time, in the order that the model requested them.
 *
 * Pi runs a full batch of tool calls sequentially if one tool in the batch has
 * executionMode "sequential". This extension sets it on the built-in tools that
 * can change files. A batch without these tools stays parallel.
 *
 * Pi makes an extension tool active when it is registered, also when the user
 * disabled the built-in tool of the same name ("defaultTools", "--tools -bash",
 * "--no-builtin-tools", or a tool change before "/reload"). Thus the
 * replacement tools have defaultActive false: the same rules as for the
 * built-in tools then make them active.
 *
 * The replacement "bash" tool does not get the "shellPath" and
 * "shellCommandPrefix" settings. If you set them, pass them to
 * createBashToolDefinition() as "shellPath" and "commandPrefix".
 */
import {
	createBashToolDefinition,
	createEditToolDefinition,
	createWriteToolDefinition,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	const cwd = process.cwd();
	const same = { executionMode: "sequential", defaultActive: false } as const;
	pi.registerTool({ ...createBashToolDefinition(cwd), ...same });
	pi.registerTool({ ...createEditToolDefinition(cwd), ...same });
	pi.registerTool({ ...createWriteToolDefinition(cwd), ...same });
}
