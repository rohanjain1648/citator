// npm pack → install the tarball into a temp project → run `citator --version` and `citator demo`.
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const sh = (cmd, cwd) => execSync(cmd, { cwd, stdio: ["ignore", "pipe", "inherit"], encoding: "utf-8" });
const dir = mkdtempSync(join(tmpdir(), "citator-smoke-"));
try {
  const tgz = sh(`npm pack --silent --pack-destination "${dir}"`, root).trim().split("\n").pop();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module" }));
  sh(`npm install --silent --no-audit --no-fund "${join(dir, tgz)}"`, dir);
  const version = sh("npx --no-install citator --version", dir).trim();
  const demo = sh(`npx --no-install citator demo --dir "${join(dir, "demo")}"`, dir);
  for (const flag of ["🔴", "🟡", "🔵", "🟢"]) if (!demo.includes(flag)) throw new Error(`demo output lacks ${flag}`);
  console.log(`smoke ok: citator ${version}, demo printed all four flags`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
