import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { defaultPython, parseBridgeOutput, runBridge } from "../src/bridge.ts";

const script = join(import.meta.dirname, "fixtures", "fake_bridge.py");
const python = process.platform === "win32" ? "python" : "python3";

test("passes arguments and decodes UTF-8 JSON", async () => {
  const result = await runBridge(["ok", "--udid", "abc"], { python, script });
  assert.deepEqual(result, {
    ok: true,
    data: { args: ["--udid", "abc"], name: "iPhone de test é" },
  });
});

test("keeps the bridge error code", async () => {
  const result = await runBridge(["fail"], { python, script });
  assert.deepEqual(result, {
    ok: false,
    error: { code: "NOT_PAIRED", message: "NotPairedError" },
  });
});

test("maps unknown error codes to DEVICE_ERROR", async () => {
  const result = await runBridge(["weird-code"], { python, script });
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.error.code, "DEVICE_ERROR");
});

test("reports non-JSON output as PROTOCOL_ERROR", async () => {
  const result = await runBridge(["garbage"], { python, script });
  assert.equal(!result.ok && result.error.code, "PROTOCOL_ERROR");
});

test("reports empty output with stderr tail", async () => {
  const result = await runBridge(["silent"], { python, script });
  assert.equal(!result.ok && result.error.code, "PROTOCOL_ERROR");
  assert.match(!result.ok ? result.error.message : "", /boom on stderr/);
});

test("kills the child on timeout", async () => {
  const started = Date.now();
  const result = await runBridge(["sleep"], { python, script, timeoutMs: 300 });
  assert.equal(!result.ok && result.error.code, "TIMEOUT");
  assert.ok(Date.now() - started < 5000);
});

test("reports a missing interpreter as PYTHON_MISSING", async () => {
  const result = await runBridge(["ok"], {
    python: "definitely-not-python-xyz",
    script,
  });
  assert.equal(!result.ok && result.error.code, "PYTHON_MISSING");
});

test("defaultPython honours REA_IOS_PYTHON and platform", () => {
  assert.equal(
    defaultPython({ REA_IOS_PYTHON: "C:\\Py\\python.exe" }, "win32"),
    "C:\\Py\\python.exe",
  );
  assert.equal(defaultPython({}, "win32"), "python");
  assert.equal(defaultPython({}, "linux"), "python3");
});

test("parseBridgeOutput rejects JSON without ok", () => {
  assert.equal(parseBridgeOutput('{"data":1}').ok, false);
});
