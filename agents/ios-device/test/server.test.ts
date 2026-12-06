import assert from "node:assert/strict";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { Result } from "../src/bridge.ts";
import { createServer } from "../src/server.ts";

async function connect(reply: (args: readonly string[]) => Result<unknown>) {
  const calls: string[][] = [];
  const server = createServer(async (args) => {
    calls.push([...args]);
    return reply(args);
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, calls };
}

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const first = (result.content as { type: string; text: string }[])[0];
  assert.ok(first);
  return first.text;
}

test("advertises six read-only tools", async () => {
  const { client } = await connect(() => ({ ok: true, data: null }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "ios_battery",
    "ios_device_info",
    "ios_list_apps",
    "ios_list_devices",
    "ios_storage",
    "ios_syslog",
  ]);
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations?.destructiveHint, false, tool.name);
  }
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
