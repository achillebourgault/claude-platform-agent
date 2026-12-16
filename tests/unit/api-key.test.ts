import { apiKey as envKey, home, userHome } from "../support/env.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { API_KEY_PATH, apiKey, ownApiKey, saveApiKey } from "../../src/core/config/api-key.js";
import { sdkEnv } from "../../src/core/config/env.js";

interface ApiKeyModule {
    shellProfile(): string;
    cleanProfile(key: string): boolean;
    checkKey(key: string): Promise<"valid" | "rejected" | "unknown">;
}

const script = new URL("../../scripts/api-key.mjs", import.meta.url).href;
const { shellProfile, cleanProfile, checkKey } = (await import(script)) as ApiKeyModule;

const KEY = "sk-ant-test-key_123";
const saved = { SHELL: process.env.SHELL, ZDOTDIR: process.env.ZDOTDIR, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };

function shell(name: string | undefined): void {
    if (name === undefined) delete process.env.SHELL;
    else process.env.SHELL = name;
}

beforeEach(() => {
    delete process.env.ZDOTDIR;
    delete process.env.XDG_CONFIG_HOME;
});
afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    for (const path of [".zshrc", ".bashrc", ".bash_profile", ".profile", ".config", "zdot", "xdg"]) rmSync(join(userHome, path), { recursive: true, force: true });
});

const read = (path: string): string => readFileSync(path, "utf8");

describe("the profile of each shell", () => {
    test("zsh uses .zshrc, in ZDOTDIR when it is set", () => {
        shell("/bin/zsh");
        assert.equal(shellProfile(), join(userHome, ".zshrc"));
        process.env.ZDOTDIR = join(userHome, "zdot");
        assert.equal(shellProfile(), join(userHome, "zdot", ".zshrc"));
    });

    test("bash uses .bash_profile on macOS and .bashrc elsewhere", () => {
        shell("/usr/bin/bash");
        assert.equal(shellProfile(), join(userHome, process.platform === "darwin" ? ".bash_profile" : ".bashrc"));
    });

    test("fish uses its config.fish, in XDG_CONFIG_HOME when it is set", () => {
        shell("/usr/bin/fish");
        assert.equal(shellProfile(), join(userHome, ".config", "fish", "config.fish"));
        process.env.XDG_CONFIG_HOME = join(userHome, "xdg");
        assert.equal(shellProfile(), join(userHome, "xdg", "fish", "config.fish"));
    });

    test("any other shell, or none, uses .profile", () => {
        shell("/bin/dash");
        assert.equal(shellProfile(), join(userHome, ".profile"));
        shell(undefined);
        assert.equal(shellProfile(), join(userHome, ".profile"));
    });
});

describe("pclaude's own key", () => {
    afterEach(() => {
        rmSync(API_KEY_PATH, { force: true });
        process.env.ANTHROPIC_API_KEY = envKey;
    });

    test("is kept in pclaude's folder, readable by its owner only, and not in the environment", () => {
        assert.equal(API_KEY_PATH, join(home, "api-key"));
        writeFileSync(API_KEY_PATH, "old", { mode: 0o644 });
        saveApiKey(KEY);
        assert.equal(ownApiKey(), KEY);
        if (process.platform !== "win32") assert.equal(statSync(API_KEY_PATH).mode & 0o077, 0);
        assert.equal(process.env.ANTHROPIC_API_KEY, envKey);
    });

    test("comes before the variable, and only the sessions pclaude starts receive it", () => {
        assert.equal(sdkEnv("auto").ANTHROPIC_API_KEY, envKey, "without a key of its own, the variable is used");
        saveApiKey(KEY);
        assert.equal(sdkEnv("auto").ANTHROPIC_API_KEY, KEY);
        delete process.env.ANTHROPIC_API_KEY;
        assert.equal(sdkEnv("auto").ANTHROPIC_API_KEY, KEY);
        assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
    });

    test("there is none without a file, a variable or a registry", { skip: process.platform === "win32" }, () => {
        delete process.env.ANTHROPIC_API_KEY;
        assert.equal(apiKey(), undefined);
    });
});

describe("taking the key out of the profile", () => {
    test("removes every assignment of this key and nothing else", () => {
        shell("/bin/zsh");
        const profile = join(userHome, ".zshrc");
        writeFileSync(profile, `# export ANTHROPIC_API_KEY="${KEY}"\nexport EDITOR=vim\n  export ANTHROPIC_API_KEY=${KEY} # mine\nexport OTHER=1\nexport ANTHROPIC_API_KEY="${KEY}"`);
        assert.equal(cleanProfile(KEY), true);
        assert.equal(read(profile), `# export ANTHROPIC_API_KEY="${KEY}"\nexport EDITOR=vim\nexport OTHER=1\n`);
        assert.equal(cleanProfile(KEY), false);
    });

    test("understands fish", () => {
        shell("/usr/bin/fish");
        const profile = join(userHome, ".config", "fish", "config.fish");
        mkdirSync(dirname(profile), { recursive: true });
        writeFileSync(profile, `set -gx ANTHROPIC_API_KEY "${KEY}"\nset -gx EDITOR vim\n`);
        assert.equal(cleanProfile(KEY), true);
        assert.equal(read(profile), "set -gx EDITOR vim\n");
    });

    test("leaves another key, and a missing profile, alone", () => {
        shell("/bin/zsh");
        assert.equal(cleanProfile(KEY), false);
        assert.equal(existsSync(join(userHome, ".zshrc")), false);
        const other = `export ANTHROPIC_API_KEY="${KEY}-other"\n`;
        writeFileSync(join(userHome, ".zshrc"), other);
        assert.equal(cleanProfile(KEY), false);
        assert.equal(read(join(userHome, ".zshrc")), other);
    });
});

describe("checkKey", () => {
    const realFetch = globalThis.fetch;
    afterEach(() => void (globalThis.fetch = realFetch));

    const answering = (status: number): void => void (globalThis.fetch = (async () => new Response("{}", { status })) as typeof fetch);

    test("says valid, rejected or unknown, and sends the key only in its header", async () => {
        let seen: { url: string; headers: Record<string, string> } | undefined;
        globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
            seen = { url, headers: init.headers };
            return new Response("{}", { status: 200 });
        }) as unknown as typeof fetch;
        assert.equal(await checkKey(KEY), "valid");
        assert.equal(seen?.url, "https://api.anthropic.com/v1/models?limit=1");
        assert.equal(seen?.headers["x-api-key"], KEY);

        for (const status of [401, 403]) {
            answering(status);
            assert.equal(await checkKey(KEY), "rejected", String(status));
        }
        for (const status of [429, 500, 404]) {
            answering(status);
            assert.equal(await checkKey(KEY), "unknown", String(status));
        }
        globalThis.fetch = (async () => {
            throw new Error("offline");
        }) as typeof fetch;
        assert.equal(await checkKey(KEY), "unknown");
    });
});
