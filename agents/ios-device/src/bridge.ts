import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Error codes produced by the Python bridge, plus the ones owned by this runner. */
export type BridgeErrorCode =
  | "ENGINE_MISSING"
  | "PYTHON_MISSING"
  | "NO_DEVICE"
  | "USBMUX_UNAVAILABLE"
  | "NOT_PAIRED"
  | "DEVICE_LOCKED"
  | "SERVICE_UNAVAILABLE"
  | "DEVICE_ERROR"
  | "INVALID_ARGUMENT"
  | "CONFIRMATION_REQUIRED"
  | "LOCAL_FILE_ERROR"
  | "NOT_FOUND"
  | "INSTALL_FAILED"
  | "DEVELOPER_MODE_REQUIRED"
  | "DEVELOPER_IMAGE_REQUIRED"
  | "TIMEOUT"
  | "PROTOCOL_ERROR";

export interface BridgeError {
  readonly code: BridgeErrorCode;
  readonly message: string;
}

export type Result<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: BridgeError };

export interface BridgeOptions {
  /** Python interpreter. Defaults to REA_IOS_PYTHON, then `python` on Windows and `python3` elsewhere. */
  readonly python?: string;
  /** Bridge script path. Defaults to the bundled bridge/rea_ios_bridge.py. */
  readonly script?: string;
  /** Hard limit for one call, in milliseconds. */
  readonly timeoutMs?: number;
}

const KNOWN_CODES = new Set<string>([
  "ENGINE_MISSING",
  "NO_DEVICE",
  "USBMUX_UNAVAILABLE",
  "NOT_PAIRED",
  "DEVICE_LOCKED",
  "SERVICE_UNAVAILABLE",
  "DEVICE_ERROR",
  "INVALID_ARGUMENT",
  "CONFIRMATION_REQUIRED",
  "LOCAL_FILE_ERROR",
  "NOT_FOUND",
  "INSTALL_FAILED",
  "DEVELOPER_MODE_REQUIRED",
  "DEVELOPER_IMAGE_REQUIRED",
]);

const MAX_STDOUT_BYTES = 16 * 1024 * 1024;

export function defaultPython(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const configured = env["REA_IOS_PYTHON"];
  if (configured !== undefined && configured.trim() !== "") return configured;
  return platform === "win32" ? "python" : "python3";
}

export function defaultScript(): string {
  // dist/bridge.js and src/bridge.ts both live one level below the package root.
  return join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "bridge",
    "rea_ios_bridge.py",
  );
}

/** Parse the single JSON document the bridge prints. Unknown shapes become PROTOCOL_ERROR. */
export function parseBridgeOutput(stdout: string): Result<unknown> {
  const text = stdout.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      error: {
        code: "PROTOCOL_ERROR",
        message: `Bridge did not print JSON: ${text.slice(0, 300)}`,
      },
    };
  }
  if (typeof parsed !== "object" || parsed === null || !("ok" in parsed)) {
    return {
      ok: false,
      error: {
        code: "PROTOCOL_ERROR",
        message: "Bridge JSON has no `ok` field",
      },
    };
  }
  const record = parsed as Record<string, unknown>;
  if (record["ok"] === true) return { ok: true, data: record["data"] };
  const err = record["error"];
  if (typeof err === "object" && err !== null) {
    const code = (err as Record<string, unknown>)["code"];
    const message = (err as Record<string, unknown>)["message"];
    if (typeof code === "string" && typeof message === "string") {
      return {
        ok: false,
        error: {
          code: KNOWN_CODES.has(code)
            ? (code as BridgeErrorCode)
            : "DEVICE_ERROR",
          message,
        },
      };
    }
  }
  return {
    ok: false,
    error: {
      code: "PROTOCOL_ERROR",
      message: "Bridge error has no code/message",
    },
  };
}

/** Run one bridge command in a child process and return its parsed result. Never throws. */
export function runBridge(
  args: readonly string[],
  options: BridgeOptions = {},
): Promise<Result<unknown>> {
  const python = options.python ?? defaultPython();
  const script = options.script ?? defaultScript();
  const timeoutMs = options.timeoutMs ?? 30_000;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: Result<unknown>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    // -E -P (Python 3.11+): ignore PYTHON* variables and keep the working
    // directory out of sys.path. Not -I: it also drops the user site-packages,
    // where `pip install --user pymobiledevice3` lives (seen on Windows).
    const child = spawn(python, ["-E", "-P", script, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    });

    const out: Buffer[] = [];
    let outBytes = 0;
    let errTail = "";
    child.stdout.on("data", (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > MAX_STDOUT_BYTES) {
        child.kill();
        finish({
          ok: false,
          error: {
            code: "PROTOCOL_ERROR",
            message: "Bridge output exceeded 16 MiB",
          },
        });
        return;
      }
      out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errTail = (errTail + chunk.toString("utf8")).slice(-2000);
    });

    const timer = setTimeout(() => {
      child.kill();
      finish({
        ok: false,
        error: {
          code: "TIMEOUT",
          message: `Bridge command timed out after ${timeoutMs} ms`,
        },
      });
    }, timeoutMs);

    child.on("error", (err: NodeJS.ErrnoException) => {
      const code: BridgeErrorCode =
        err.code === "ENOENT" ? "PYTHON_MISSING" : "DEVICE_ERROR";
      finish({
        ok: false,
        error: {
          code,
          message:
            code === "PYTHON_MISSING"
              ? `Python interpreter not found: ${python}. Install Python 3.10+ or set REA_IOS_PYTHON.`
              : err.message,
        },
      });
    });

    child.on("close", () => {
      const stdout = Buffer.concat(out).toString("utf8");
      if (stdout.trim() === "") {
        finish({
          ok: false,
          error: {
            code: "PROTOCOL_ERROR",
            message: `Bridge printed nothing. stderr: ${errTail.trim()}`,
          },
        });
        return;
      }
      finish(parseBridgeOutput(stdout));
    });
  });
}
