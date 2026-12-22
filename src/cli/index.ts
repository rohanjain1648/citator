#!/usr/bin/env node
import { KEEP_RUNNING, run } from "./commands.js";

const code = await run(process.argv.slice(2), {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  cwd: process.cwd(),
  env: process.env,
  color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
});
// `mcp` keeps running on stdio; everything else exits with its code.
if (code !== KEEP_RUNNING) process.exit(code);
