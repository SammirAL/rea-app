import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { runBridge, type BridgeOptions, type Result } from "./bridge.ts";

export const SERVER_NAME = "rea-ios-device";
export const SERVER_VERSION = "0.1.0";

/** Runs one bridge command. Injected so tests can replace the Python process. */
export type BridgeRunner = (
  args: readonly string[],
) => Promise<Result<unknown>>;

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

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
};

const udid = z
  .string()
  .regex(
    /^[0-9A-Fa-f-]{24,40}$/,
    "UDID: 24 to 40 hex digits, optionally with a dash",
  )
  .optional()
  .describe(
    "Target device UDID from ios_list_devices. Omit when exactly one device is connected.",
  );

function udidArgs(value: string | undefined): string[] {
  return value === undefined ? [] : ["--udid", value];
}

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

  server.registerTool(
    "ios_list_devices",
    {
      title: "List iOS devices",
      description:
        "List iOS/iPadOS devices visible to usbmuxd (USB and Wi-Fi sync). Returns [{udid, connection}]. Call first to get a UDID.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => toToolResult(await runner(["list"])),
  );

  server.registerTool(
    "ios_device_info",
    {
      title: "Device information",
      description:
        "Read lockdown identity of a paired device: name, model, iOS version and build, serial, UDID, IMEI, activation state, Wi-Fi/Bluetooth MAC. Set full=true for every lockdown value (large).",
      inputSchema: {
        udid,
        full: z.boolean().default(false).describe("Return all lockdown values"),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      toToolResult(
        await runner([
          "info",
          ...udidArgs(args.udid),
          ...(args.full ? ["--full"] : []),
        ]),
      ),
  );

  server.registerTool(
    "ios_battery",
    {
      title: "Battery health",
      description:
        "Read battery state through diagnostics_relay: charge, cycle count, design and full-charge capacity, temperature, charging state. Set full=true to add raw IORegistry data.",
      inputSchema: {
        udid,
        full: z
          .boolean()
          .default(false)
          .describe("Include raw IORegistry battery entry"),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      toToolResult(
        await runner([
          "battery",
          ...udidArgs(args.udid),
          ...(args.full ? ["--full"] : []),
        ]),
      ),
  );

  server.registerTool(
    "ios_storage",
    {
      title: "Storage usage",
      description:
        "Read disk capacity and usage from the lockdown com.apple.disk_usage domain (bytes).",
      inputSchema: { udid },
      annotations: READ_ONLY,
    },
    async (args) =>
      toToolResult(await runner(["storage", ...udidArgs(args.udid)])),
  );

  server.registerTool(
    "ios_list_apps",
    {
      title: "Installed apps",
      description:
        "List installed apps via installation_proxy, sorted by bundle id: bundle id, name, version, type, signer. sizes=true adds disk usage but is slower.",
      inputSchema: {
        udid,
        type: z
          .enum(["User", "System", "Any"])
          .default("User")
          .describe("Which apps to list"),
        sizes: z
          .boolean()
          .default(false)
          .describe("Compute app and data sizes"),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      toToolResult(
        await runner([
          "apps",
          ...udidArgs(args.udid),
          "--type",
          args.type,
          ...(args.sizes ? ["--sizes"] : []),
        ]),
      ),
  );

  server.registerTool(
    "ios_syslog",
    {
      title: "Read device syslog",
      description:
        "Capture live syslog lines for a bounded window, optionally filtered by a case-insensitive substring. Stops at `lines` matches or after `seconds`.",
      inputSchema: {
        udid,
        lines: z
          .number()
          .int()
          .min(1)
          .max(2000)
          .default(200)
          .describe("Maximum matching lines to return"),
        seconds: z
          .number()
          .min(0.5)
          .max(60)
          .default(5)
          .describe("Capture window in seconds"),
        grep: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Keep only lines containing this text"),
      },
      annotations: { ...READ_ONLY, idempotentHint: false },
    },
    async (args) =>
      toToolResult(
        await runner([
          "syslog",
          ...udidArgs(args.udid),
          "--lines",
          String(args.lines),
          "--seconds",
          String(args.seconds),
          ...(args.grep === undefined ? [] : ["--grep", args.grep]),
        ]),
      ),
  );

  return server;
}

export function defaultRunner(options: BridgeOptions = {}): BridgeRunner {
  return (args) => {
    // syslog needs its own window plus connection setup time.
    const seconds =
      args[0] === "syslog"
        ? Number(args[args.indexOf("--seconds") + 1] ?? 5)
        : 0;
    return runBridge(args, { timeoutMs: 30_000 + seconds * 1000, ...options });
  };
}
