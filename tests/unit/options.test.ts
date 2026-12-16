import { root } from "../support/env.js";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { parseRun, splitList, UsageError } from "../../src/core/cli/options.js";
import type { RunOptions } from "../../src/core/sdk/options.js";
import { CONFIG_PATH, PCLAUDE_HOME } from "../../src/core/config/settings.js";

afterEach(() => rmSync(CONFIG_PATH, { force: true }));

function run(...args: string[]): RunOptions {
    const options = parseRun(args);
    assert.ok(typeof options === "object");
    return options;
}

const usageError = (message: RegExp) => (error: unknown): boolean => error instanceof UsageError && message.test(error.message);

describe("splitList", () => {
    test("splits on commas and spaces but keeps commas inside parentheses", () => {
        assert.deepEqual(splitList("Bash(git log:*),Read"), ["Bash(git log:*)", "Read"]);
        assert.deepEqual(splitList("Read Edit  Write"), ["Read", "Edit", "Write"]);
        assert.deepEqual(splitList("Bash(a,b),Read"), ["Bash(a,b)", "Read"]);
        assert.deepEqual(splitList(""), []);
    });
});

describe("a conversation", () => {
    test("takes its defaults from the configuration", () => {
        const options = run();
        assert.equal(options.model, "sonnet");
        assert.equal(options.effort, "medium");
        assert.equal(options.permissionMode, "auto");
        assert.equal(options.prompt, "");
        assert.equal(options.print, false);
        assert.equal(options.outputFormat, "text");
        assert.deepEqual([options.addDirs, options.allowedTools, options.disallowedTools], [[], [], []]);

        mkdirSync(PCLAUDE_HOME, { recursive: true });
        writeFileSync(CONFIG_PATH, JSON.stringify({ model: "opus", effort: "max", "permission-mode": "plan", thinking: "true", "cache-ttl": "1h", "auto-compact": "300k" }));
        const configured = run();
        assert.deepEqual(
            [configured.model, configured.effort, configured.permissionMode, configured.thinking, configured.cacheTtl, configured.autoCompact],
            ["opus", "max", "plan", true, "1h", 300_000],
        );
    });

    test("joins the words that are not flags into the prompt, wherever the flags are", () => {
        assert.equal(run("fix", "the", "-p", "bug").prompt, "fix the bug");
        assert.equal(run("-m", "haiku", "hello", "world").prompt, "hello world");
        assert.equal(run("-").prompt, "-");
    });

    test("understands every long form and short form of a flag", () => {
        assert.equal(run("--model", "OPUS").model, "opus", "an alias is case insensitive");
        assert.equal(run("-m", "claude-opus-4-1").model, "claude-opus-4-1");
        assert.equal(run("--effort", "HIGH").effort, "high");
        assert.equal(run("-e", "xhigh").effort, "xhigh");
        assert.equal(run("--permission-mode", "acceptEdits").permissionMode, "acceptEdits");
        assert.equal(run("--print").print, true);
        assert.equal(run("-p").print, true);
        assert.equal(run("--continue").continueLast, true);
        assert.equal(run("-c").continueLast, true);
        assert.equal(run("--resume", "abc").resume, "abc");
        assert.equal(run("-r", "abc", "--fork-session").forkSession, true);
        assert.equal(run("--thinking").thinking, true);
        assert.equal(run("--no-thinking").thinking, false);
        assert.equal(run("-i").print, false);
        assert.equal(run("--interactive").print, false);
        assert.equal(run("--append-system-prompt", "Be brief").appendSystemPrompt, "Be brief");
        const servers = join(root, "servers.json");
        writeFileSync(servers, "{}");
        assert.equal(run("--mcp-config", servers).mcpConfig, servers);
        assert.throws(() => run("--mcp-config", join(root, "missing.json")), usageError(/--mcp-config: no such file/));
        assert.equal(run("--cache-ttl", "5m").cacheTtl, "5m");
        assert.equal(run("--auto-compact", "1m").autoCompact, 1_000_000);
    });

    test("collects the folders and the tools, in both spellings of the tool flags", () => {
        const options = run("--add-dir", "a", "--add-dir", "b", "--allowed-tools", "Read,Bash(git log:*)", "--allowedTools", "Edit", "--disallowedTools", "Write Bash", "--disallowed-tools", "Task");
        assert.deepEqual(options.addDirs, ["a", "b"]);
        assert.deepEqual(options.allowedTools, ["Read", "Bash(git log:*)", "Edit"]);
        assert.deepEqual(options.disallowedTools, ["Write", "Bash", "Task"]);
    });

    test("accepts the three output formats and numbers that make sense", () => {
        for (const format of ["text", "json", "stream-json"] as const) assert.equal(run("--output-format", format).outputFormat, format);
        const limits = run("--max-turns", "5", "--max-budget", "0.5");
        assert.equal(limits.maxTurns, 5);
        assert.equal(limits.maxBudgetUsd, 0.5);
    });

    test("refuses what it cannot understand, with a message that says how to fix it", () => {
        assert.throws(() => parseRun(["--bogus"]), usageError(/Unknown option '--bogus'/));
        assert.throws(() => parseRun(["-m"]), usageError(/--model <value>' argument missing/));
        assert.throws(() => parseRun(["--model", "nonsense"]), usageError(/Invalid model: nonsense.*opus, sonnet, haiku, fable/));
        assert.throws(() => parseRun(["-e", "extreme"]), usageError(/Invalid effort: extreme.*low, medium/));
        assert.throws(() => parseRun(["--permission-mode", "yolo"]), usageError(/Invalid permission mode: yolo.*bypassPermissions/));
        assert.throws(() => parseRun(["--output-format", "xml"]), usageError(/text, json, stream-json/));
        assert.throws(() => parseRun(["--max-turns", "0"]), usageError(/--max-turns expects a positive integer/));
        assert.throws(() => parseRun(["--max-turns", "1.5"]), usageError(/positive integer/));
        assert.throws(() => parseRun(["--max-budget=-1"]), usageError(/--max-budget expects an amount in USD/));
        assert.throws(() => parseRun(["--max-budget", "lots"]), usageError(/amount in USD/));
        assert.throws(() => parseRun(["--cache-ttl", "1d"]), usageError(/auto, 5m, 1h/));
        assert.throws(() => parseRun(["--auto-compact", "10k"]), usageError(/between 100k and 1m/));
    });

    test("help and version win over a prompt", () => {
        for (const args of [["-m", "opus", "--help"], ["hello", "-h"]]) assert.equal(parseRun(args), "help");
        for (const args of [["--version"], ["-v"]]) assert.equal(parseRun(args), "version");
    });
});
