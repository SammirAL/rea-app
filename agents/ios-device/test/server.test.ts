import assert from "node:assert/strict";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { Result } from "../src/bridge.ts";
import { createServer } from "../src/server.ts";

async function connect(reply: (args: readonly string[]) => Result<unknown>) {
  const calls: string[][] = [];
  const budgets: number[] = [];
  const server = createServer(async (args, extraSeconds) => {
    calls.push([...args]);
    budgets.push(extraSeconds);
    return reply(args);
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, calls, budgets };
}

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const first = (result.content as { type: string; text: string }[])[0];
  assert.ok(first);
  return first.text;
}

const WRITE_TOOLS = [
  "ios_app_install",
  "ios_app_uninstall",
  "ios_files_delete",
  "ios_files_push",
  "ios_power",
  "ios_profile_install",
  "ios_profile_remove",
  "ios_set_name",
];

test("advertises read-only and confirmed write tools", async () => {
  const { client } = await connect(() => ({ ok: true, data: null }));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 21);
  for (const tool of tools) {
    const write = WRITE_TOOLS.includes(tool.name);
    assert.equal(tool.annotations?.readOnlyHint, !write, tool.name);
    assert.equal(tool.annotations?.destructiveHint, write, tool.name);
    const required =
      (tool.inputSchema as { required?: string[] }).required ?? [];
    assert.equal(required.includes("confirm"), write, tool.name);
  }
  assert.deepEqual(
    tools
      .filter((t) => t.annotations?.destructiveHint === true)
      .map((t) => t.name)
      .sort(),
    WRITE_TOOLS,
  );
});

test("write tools refuse to run without confirm=true", async () => {
  const { client, calls } = await connect(() => ({ ok: true, data: null }));
  for (const confirm of [undefined, false]) {
    const result = await client.callTool({
      name: "ios_app_uninstall",
      arguments: {
        bundle: "com.example.app",
        ...(confirm === undefined ? {} : { confirm }),
      },
    });
    assert.equal(result.isError, true);
  }
  assert.equal(calls.length, 0);
});

test("write tools pass --confirm to the bridge", async () => {
  const { client, calls, budgets } = await connect(() => ({
    ok: true,
    data: null,
  }));
  await client.callTool({
    name: "ios_power",
    arguments: { action: "restart", confirm: true },
  });
  await client.callTool({
    name: "ios_app_install",
    arguments: { src: "C:\\apps\\demo.ipa", upgrade: true, confirm: true },
  });
  assert.deepEqual(calls, [
    ["power", "--action", "restart", "--confirm"],
    ["app-install", "--src", "C:\\apps\\demo.ipa", "--upgrade", "--confirm"],
  ]);
  assert.deepEqual(budgets, [0, 900]);
});

test("file tools map container and paths", async () => {
  const { client, calls } = await connect(() => ({ ok: true, data: null }));
  await client.callTool({
    name: "ios_files_list",
    arguments: { path: "/DCIM" },
  });
  await client.callTool({
    name: "ios_files_pull",
    arguments: {
      app: "com.example.app",
      documents_only: true,
      path: "/Documents",
      dest: "/tmp/out",
    },
  });
  assert.deepEqual(calls, [
    ["files-list", "--path", "/DCIM", "--limit", "500"],
    [
      "files-pull",
      "--app",
      "com.example.app",
      "--documents-only",
      "--path",
      "/Documents",
      "--dest",
      "/tmp/out",
    ],
  ]);
});

test("rejects relative local paths and parent traversal", async () => {
  const { client, calls } = await connect(() => ({ ok: true, data: null }));
  const relative = await client.callTool({
    name: "ios_screenshot",
    arguments: { dest: "shot.png" },
  });
  const traversal = await client.callTool({
    name: "ios_files_list",
    arguments: { path: "/DCIM/../../etc" },
  });
  assert.equal(relative.isError, true);
  assert.equal(traversal.isError, true);
  assert.equal(calls.length, 0);
});

test("maps tool arguments to bridge arguments", async () => {
  const { client, calls } = await connect(() => ({ ok: true, data: [] }));
  const udid = "00008110-001A2B3C4D5E801E";
  await client.callTool({ name: "ios_list_devices", arguments: {} });
  await client.callTool({
    name: "ios_device_info",
    arguments: { udid, full: true },
  });
  await client.callTool({
    name: "ios_list_apps",
    arguments: { type: "Any", sizes: true },
  });
  await client.callTool({
    name: "ios_syslog",
    arguments: { udid, lines: 10, seconds: 2, grep: "SpringBoard" },
  });
  assert.deepEqual(calls, [
    ["list"],
    ["info", "--udid", udid, "--full"],
    ["apps", "--type", "Any", "--sizes"],
    [
      "syslog",
      "--udid",
      udid,
      "--lines",
      "10",
      "--seconds",
      "2",
      "--grep",
      "SpringBoard",
    ],
  ]);
});

test("returns data as JSON text", async () => {
  const { client } = await connect(() => ({
    ok: true,
    data: [{ udid: "x", connection: "USB" }],
  }));
  const result = await client.callTool({
    name: "ios_list_devices",
    arguments: {},
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(text(result)), [
    { udid: "x", connection: "USB" },
  ]);
});

test("returns typed errors with a remediation hint", async () => {
  const { client } = await connect(() => ({
    ok: false,
    error: { code: "NOT_PAIRED", message: "NotPairedError" },
  }));
  const result = await client.callTool({ name: "ios_battery", arguments: {} });
  assert.equal(result.isError, true);
  const payload = JSON.parse(text(result));
  assert.equal(payload.error.code, "NOT_PAIRED");
  assert.match(payload.hint, /Trust This Computer/);
});

test("rejects a malformed UDID before reaching the bridge", async () => {
  const { client, calls } = await connect(() => ({ ok: true, data: null }));
  const result = await client.callTool({
    name: "ios_storage",
    arguments: { udid: "../../etc" },
  });
  assert.equal(result.isError, true);
  assert.equal(calls.length, 0);
});
