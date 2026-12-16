import { spawn } from "node:child_process";
import { dim, green, line, red } from "../../core/ui/style.js";

const MAX_LINES = 200;
const TIMEOUT_MS = 120_000;

/** Runs a shell command typed after "!" and prints its output. Returns a short report for the agent's context. */
export function runShell(command: string): Promise<string> {
    const [file, args]: [string, string[]] =
        process.platform === "win32"
            ? ["powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]]
            : [process.env.SHELL ?? "/bin/sh", ["-c", command]];
    return new Promise((resolve) => {
        line(`${green("!")} ${command}`);
        const child = spawn(file, args, { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], timeout: TIMEOUT_MS });
        let output = "";
        child.stdout.on("data", (d: Buffer) => (output += d.toString("utf8")));
        child.stderr.on("data", (d: Buffer) => (output += d.toString("utf8")));
        const finish = (status: string): void => {
            const rows = output.replace(/\r\n/g, "\n").trimEnd().split("\n");
            const shown = rows.slice(0, MAX_LINES);
            if (output.trim()) line(shown.map((r) => "  " + r).join("\n"));
            if (rows.length > MAX_LINES) line(dim(`  … +${rows.length - MAX_LINES} lines`));
            line(dim(`  ${status}`));
            line();
            resolve(`I ran \`${command}\` in the terminal (${status}). Output:\n${shown.join("\n")}`);
        };
        child.on("error", (error) => finish(red(error.message)));
        child.on("close", (code) => finish(code === 0 ? "exit 0" : `exit ${code ?? "?"}`));
    });
}
