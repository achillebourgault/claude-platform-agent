import "../support/env.js";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, test } from "node:test";
import { CLAUDE_SETTINGS_PATH, CONFIG_KEYS, CONFIG_PATH, explainConfig, loadConfig, setConfigValue } from "../../src/core/config/settings.js";

afterEach(() => {
    rmSync(CONFIG_PATH, { force: true });
    rmSync(CLAUDE_SETTINGS_PATH, { force: true });
});

function write(path: string, content: unknown): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
}

const sourceOf = (key: string): string | undefined => explainConfig().find((entry) => entry.key === key)?.source;

describe("without any file", () => {
    test("every setting has its default and says so", () => {
        assert.deepEqual(loadConfig(), {
            model: "sonnet",
            effort: "medium",
            "permission-mode": "auto",
            thinking: false,
            "cache-ttl": "auto",
            "auto-compact": 0,
            delegate: true,
            "max-depth": 1,
            "max-agents": 8,
            "agent-budget": 0,
            "monthly-budget": 0,
            "billing-day": 1,
            "check-updates": true,
        });
        assert.ok(explainConfig().every((entry) => entry.source === "default"));
        assert.deepEqual(explainConfig().map((entry) => entry.key), CONFIG_KEYS);
    });
});

describe("Claude Code's settings", () => {
    test("fill in what pclaude does not set itself", () => {
        write(CLAUDE_SETTINGS_PATH, {
            model: "opus",
            effortLevel: "high",
            permissions: { defaultMode: "acceptEdits" },
            alwaysThinkingEnabled: true,
            promptCacheTtl: "1h",
            autoCompactWindow: 300000,
        });
        const config = loadConfig();
        assert.equal(config.model, "opus");
        assert.equal(config.effort, "high");
        assert.equal(config["permission-mode"], "acceptEdits");
        assert.equal(config.thinking, true);
        assert.equal(config["cache-ttl"], "1h");
        assert.equal(config["auto-compact"], 300000);
        for (const key of ["model", "effort", "permission-mode", "thinking", "cache-ttl", "auto-compact"]) assert.equal(sourceOf(key), "Claude Code", key);
        for (const key of ["delegate", "max-depth", "max-agents", "agent-budget"]) assert.equal(sourceOf(key), "default", key);
    });

    test("lose to pclaude's own file, setting by setting", () => {
        write(CLAUDE_SETTINGS_PATH, { model: "opus", effortLevel: "high" });
        write(CONFIG_PATH, { model: "haiku" });
        const config = loadConfig();
        assert.equal(config.model, "haiku");
        assert.equal(config.effort, "high");
        assert.equal(sourceOf("model"), "pclaude");
        assert.equal(sourceOf("effort"), "Claude Code");
    });

    test("are ignored when a value is one that only Claude Code understands", () => {
        write(CLAUDE_SETTINGS_PATH, { model: "not a model!", effortLevel: "ultra", permissions: { defaultMode: "yolo" }, autoCompactWindow: 5 });
        assert.equal(loadConfig().model, "sonnet");
        assert.equal(loadConfig().effort, "medium");
        assert.equal(loadConfig()["permission-mode"], "auto");
        assert.equal(loadConfig()["auto-compact"], 0);
        assert.ok(explainConfig().every((entry) => entry.source === "default"));
    });

    test("are ignored when the file is damaged or has the wrong shape", () => {
        for (const content of ["{ not json", "[1, 2]", "42", "null", ""]) {
            write(CLAUDE_SETTINGS_PATH, content);
            assert.equal(loadConfig().model, "sonnet", JSON.stringify(content));
        }
        write(CLAUDE_SETTINGS_PATH, { permissions: "everything" });
        assert.equal(loadConfig()["permission-mode"], "auto");
    });
});

describe("pclaude's own file", () => {
    test("accepts values as text or as JSON numbers and booleans", () => {
        write(CONFIG_PATH, { "max-agents": 3, "max-depth": "2", thinking: true, "agent-budget": 1.5, delegate: false });
        const config = loadConfig();
        assert.equal(config["max-agents"], 3);
        assert.equal(config["max-depth"], 2);
        assert.equal(config.thinking, true);
        assert.equal(config["agent-budget"], 1.5);
        assert.equal(config.delegate, false);
    });

    test("must be valid: a damaged file is an error that names the file, never silently ignored", () => {
        for (const content of ["{ not json", "[]", "7"]) {
            write(CONFIG_PATH, content);
            assert.throws(() => loadConfig(), (error: unknown) => error instanceof Error && error.message.startsWith(`${CONFIG_PATH} cannot be read`), content);
        }
    });

    test("must hold valid values: a bad one is an error that names the file", () => {
        write(CONFIG_PATH, { model: "nonsense" });
        assert.throws(() => loadConfig(), (error: unknown) => error instanceof Error && error.message.includes(CONFIG_PATH) && error.message.includes("Invalid model: nonsense"));
    });

    test("a damaged file is not overwritten by config set", () => {
        write(CONFIG_PATH, "{ my precious notes");
        assert.throws(() => setConfigValue("model", "opus"), /cannot be read/);
        assert.equal(readFileSync(CONFIG_PATH, "utf8"), "{ my precious notes");
    });
});

describe("config set and unset", () => {
    test("write the file, creating its folder, and keep the other settings", () => {
        rmSync(dirname(CONFIG_PATH), { recursive: true, force: true });
        setConfigValue("model", "opus");
        setConfigValue("max-agents", "4");
        assert.deepEqual(JSON.parse(readFileSync(CONFIG_PATH, "utf8")), { model: "opus", "max-agents": "4" });
        assert.equal(loadConfig()["max-agents"], 4);
        assert.ok(readFileSync(CONFIG_PATH, "utf8").endsWith("\n"));
    });

    test("unset goes back to Claude Code's value, then to the default", () => {
        write(CLAUDE_SETTINGS_PATH, { model: "haiku" });
        setConfigValue("model", "opus");
        assert.equal(loadConfig().model, "opus");
        setConfigValue("model", undefined);
        assert.equal(loadConfig().model, "haiku");
        rmSync(CLAUDE_SETTINGS_PATH);
        assert.equal(loadConfig().model, "sonnet");
    });

    test("refuse an unknown key, listing the known ones, and an invalid value without writing it", () => {
        assert.throws(() => setConfigValue("colour", "red"), (error: unknown) => error instanceof Error && error.message.startsWith("Unknown key: colour") && error.message.includes("max-agents"));
        setConfigValue("effort", "low");
        const before = readFileSync(CONFIG_PATH, "utf8");
        assert.throws(() => setConfigValue("effort", "enormous"), /Invalid effort: enormous/);
        assert.equal(readFileSync(CONFIG_PATH, "utf8"), before);
    });

    test("check each kind of value", () => {
        const refused: [string, string, RegExp][] = [
            ["max-depth", "0", /whole number, 1 or more/],
            ["max-depth", "1.5", /whole number/],
            ["max-agents", "many", /whole number/],
            ["agent-budget", "-1", /amount in USD/],
            ["agent-budget", "free", /amount in USD/],
            ["monthly-budget", "-1", /amount in USD/],
            ["billing-day", "32", /1 to 31/],
            ["thinking", "yes", /true, false/],
            ["delegate", "all", /true, false/],
            ["cache-ttl", "2h", /cache-ttl/],
            ["auto-compact", "50k", /between 100k and 1m/],
            ["permission-mode", "yolo", /Invalid permission mode/],
        ];
        for (const [key, value, message] of refused) assert.throws(() => setConfigValue(key, value), message, `${key} ${value}`);

        setConfigValue("delegate", "false");
        assert.equal(loadConfig().delegate, false);
        setConfigValue("agent-budget", "0");
        assert.equal(loadConfig()["agent-budget"], 0);
        setConfigValue("auto-compact", "auto");
        assert.equal(loadConfig()["auto-compact"], 0);
    });
});
