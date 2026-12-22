#!/usr/bin/env node
import { startStdio } from "../mcp/server.js";
import { resolveRoot } from "../store.js";
import { VERSION } from "../version.js";

const USAGE = `citator ${VERSION} — agent memory that knows when it's out of date

Usage:
  citator mcp        Run the MCP server on stdio (drop-in for @iqidis/blackboard-mcp)
`;

const [command] = process.argv.slice(2);

if (command === "mcp") {
  await startStdio({ root: resolveRoot() });
} else if (command === undefined || command === "--help" || command === "-h") {
  process.stdout.write(USAGE);
} else if (command === "--version" || command === "-v") {
  process.stdout.write(`${VERSION}\n`);
} else {
  process.stderr.write(`Unknown command: ${command}\n\n${USAGE}`);
  process.exit(2);
}
