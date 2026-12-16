// Asks for the API key in the terminal and checks it, and takes it out of the environment of other programs.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const VARIABLE = "ANTHROPIC_API_KEY";
const KEYS_PAGE = "https://platform.claude.com/settings/keys";

/** Asks the API (free request): "valid", "rejected", or "unknown" when it could not answer. */
export async function checkKey(key) {
    try {
        const response = await fetch("https://api.anthropic.com/v1/models?limit=1", {
            headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
            signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) return "valid";
        return response.status === 401 || response.status === 403 ? "rejected" : "unknown";
    } catch {
        return "unknown";
    }
}

function openKeysPage() {
    const [command, ...args] =
        process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", KEYS_PAGE]
        : process.platform === "darwin" ? ["open", KEYS_PAGE]
        : ["xdg-open", KEYS_PAGE];
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
}

/** Reads one line without showing it. O on an empty line opens the keys page. */
function readKey() {
    const { stdin, stdout } = process;
    return new Promise((resolve) => {
        let typed = "";
        const draw = () => stdout.write(`\r\x1b[K  Key: ${"•".repeat(Math.min(typed.length, 12))}${typed ? ` (${typed.length} characters)` : ""}`);
        const finish = () => {
            stdin.off("data", onData);
            stdin.setRawMode(false);
            stdin.pause();
            stdout.write("\n");
        };
        const onData = (chunk) => {
            const text = chunk.replace(/\x1b\[[0-9;]*[A-Za-z~]/g, "");
            if (!typed && text.toLowerCase() === "o") {
                openKeysPage();
                stdout.write(`\r\x1b[K  Opening ${KEYS_PAGE}\n`);
                return draw();
            }
            for (const char of text) {
                if (char === "\x03") {
                    finish();
                    process.exit(130);
                }
                if (char === "\r" || char === "\n") {
                    finish();
                    return resolve(typed.trim());
                }
                if (char === "\x7f" || char === "\b") typed = typed.slice(0, -1);
                else if (char >= " ") typed += char;
            }
            draw();
        };
        stdin.setEncoding("utf8");
        stdin.setRawMode(true);
        stdin.on("data", onData);
        stdin.resume();
        draw();
    });
}

export function shellProfile() {
    const home = homedir();
    switch (basename(process.env.SHELL ?? "")) {
        case "zsh":
            return join(process.env.ZDOTDIR || home, ".zshrc");
        case "bash":
            return join(home, process.platform === "darwin" ? ".bash_profile" : ".bashrc");
        case "fish":
            return join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "fish", "config.fish");
        default:
            return join(home, ".profile");
    }
}

function removeUserVariable() {
    const result = spawnSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", `[Environment]::SetEnvironmentVariable('${VARIABLE}', $null, 'User')`],
        { encoding: "utf8", windowsHide: true },
    );
    if (result.status !== 0) throw new Error(result.stderr?.trim() || result.error?.message || "PowerShell failed");
}

/** Removes the lines that give this key to every program from the profile of the user's shell; false when there is none. */
export function cleanProfile(key) {
    const profile = shellProfile();
    if (!existsSync(profile)) return false;
    const current = readFileSync(profile, "utf8");
    const value = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const assignment = new RegExp(`^[ \\t]*(?:export|set -gx)[ \\t]+${VARIABLE}[= ][ \\t]*(["']?)${value}\\1[ \\t]*(?:#.*)?(?:\\r?\\n|$)`, "gm");
    const cleaned = current.replace(assignment, "");
    if (cleaned === current) return false;
    writeFileSync(profile, cleaned);
    return true;
}

/** Stops giving `key` to every program of the user. Returns where it was, or undefined when it was set elsewhere. */
export function unshareKey(key, registryKey) {
    if (process.platform === "win32") {
        if (registryKey !== key) return undefined;
        removeUserVariable();
        return "your Windows user environment";
    }
    return cleanProfile(key) ? shellProfile() : undefined;
}

/** Gives the accepted key to `save`. Returns false when the user skips. */
export async function askForKey(save) {
    console.log("Paste your API key and press Enter. Press O to open the page that creates one, or Enter alone to skip.");
    for (;;) {
        const key = await readKey();
        if (!key) return false;
        if (!/^sk-ant-[\w-]+$/.test(key)) {
            console.log('  That is not an API key: it starts with "sk-ant-". Try again.');
            continue;
        }
        const status = await checkKey(key);
        if (status === "rejected") {
            console.log("  The Claude Platform rejected this key. Try again.");
            continue;
        }
        save(key);
        console.log(`  ${status === "valid" ? "Key accepted" : "Key not checked (the API could not be reached)"} and saved for pclaude only.`);
        return true;
    }
}
