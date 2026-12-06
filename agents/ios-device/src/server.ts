import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  CallToolResult,
  ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";

import { runBridge, type BridgeOptions, type Result } from "./bridge.ts";
import { TOOLS, type Args, type Shape } from "./tools.ts";

export const SERVER_NAME = "rea-ios-device";
export const SERVER_VERSION = "0.2.0";

/** Runs one bridge command with a time budget (seconds beyond the default 30 s). */
export type BridgeRunner = (
  args: readonly string[],
  extraSeconds: number,
) => Promise<Result<unknown>>;

const HINTS: Record<string, string> = {
  ENGINE_MISSING: "Run: pip install pymobiledevice3",
  PYTHON_MISSING:
    "Install Python 3.10+ or set REA_IOS_PYTHON to the interpreter path.",
  USBMUX_UNAVAILABLE:
    "On Windows, install Apple Devices (Microsoft Store) or iTunes so the Apple Mobile Device Service runs. On Linux, start usbmuxd.",
  NO_DEVICE:
    "Connect the device by USB and unlock it, then call ios_list_devices.",
  NOT_PAIRED:
    "Unlock the device and accept 'Trust This Computer', or pair once with: pymobiledevice3 lockdown pair",
  DEVICE_LOCKED: "Unlock the device and retry.",
  DEVELOPER_MODE_REQUIRED:
    "Enable Settings > Privacy & Security > Developer Mode on the device.",
  DEVELOPER_IMAGE_REQUIRED:
    "Mount the developer disk image first: pymobiledevice3 mounter auto-mount (iOS 17+ also needs: pymobiledevice3 remote tunneld).",
};

// ------------------------------------------------------------------ server

const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const WRITE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

function toToolResult(result: Result<unknown>): CallToolResult {
  if (result.ok) {
    return { content: [{ type: "text", text: JSON.stringify(result.data) }] };
  }
  const hint = HINTS[result.error.code];
  const payload =
    hint === undefined
      ? { error: result.error }
      : { error: result.error, hint };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload) }],
  };
}

export function createServer(
  runner: BridgeRunner = defaultRunner(),
): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  for (const spec of TOOLS) {
    const write = spec.write === true;
    server.registerTool(
      spec.name,
      {
        title: spec.title,
        description: write
          ? `${spec.description} Changes the device: requires confirm=true.`
          : spec.description,
        inputSchema: spec.input,
        annotations: { ...(write ? WRITE : READ_ONLY), title: spec.title },
      },
      async (args: Args<Shape>) => {
        const bridgeArgs = spec.toArgs(args);
        if (write) bridgeArgs.push("--confirm");
        return toToolResult(
          await runner(bridgeArgs, spec.extraSeconds?.(args) ?? 0),
        );
      },
    );
  }
  return server;
}

export function defaultRunner(options: BridgeOptions = {}): BridgeRunner {
  return (args, extraSeconds) =>
    runBridge(args, { timeoutMs: (30 + extraSeconds) * 1000, ...options });
}
