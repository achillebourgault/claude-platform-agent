// Runs every tests/**/*.test.ts (or those whose path contains an argument). Node 20's --test does not expand globs,
// and npm scripts run through cmd.exe on Windows. The end-to-end tests run dist/, which is rebuilt first so it is never stale.
import { spawnSync } from "node:child_process";
import { readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function testFiles(folder) {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) return testFiles(path);
        return entry.name.endsWith(".test.ts") ? [relative(root, path)] : [];
    });
}

const filter = process.argv.slice(2);
const files = testFiles(join(root, "tests")).map((file) => file.replaceAll("\\", "/")).filter((file) => filter.length === 0 || filter.some((part) => file.includes(part))).sort();
if (files.length === 0) {
    console.error("No test file matches.");
    process.exit(1);
}
const needsBuild = files.some((file) => file.includes("/e2e/"));
if (needsBuild) {
    const build = spawnSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc")], { cwd: root, stdio: "inherit" });
    if (build.status !== 0) process.exit(build.status ?? 1);
}
const [major, minor] = process.versions.node.split(".").map(Number);
// a test that hangs must fail, not hold a job until it is killed (the flag exists from Node 20.11)
const timeout = major > 20 || (major === 20 && minor >= 11) ? ["--test-timeout=180000"] : [];
// Windows can give TEMP as a short 8.3 path (C:\Users\JOHNDO~1), which the SDK asks permission for: use the long one
const temp = realpathSync.native(tmpdir());
const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp };
const { status } = spawnSync(process.execPath, ["--import", "tsx", "--test", ...timeout, ...files], { cwd: root, stdio: "inherit", env });
process.exit(status ?? 1);
