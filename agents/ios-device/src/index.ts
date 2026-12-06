#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { runBridge } from "./bridge.ts";
import { createServer } from "./server.ts";

async function main(): Promise<void> {
  if (process.argv.includes("--doctor")) {
    // Quick environment check without starting the MCP server.
    const result = await runBridge(["version"], { timeoutMs: 15_000 });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

main().catch((err: unknown) => {
  process.stderr.write(
    `rea-ios-device: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
});
