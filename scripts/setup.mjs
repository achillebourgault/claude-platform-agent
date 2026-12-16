#!/usr/bin/env node
// One-shot setup after cloning: installs dependencies, builds, puts `pclaude` on the PATH, sets the API key
// and offers the skill for other agents.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { askForKey, checkKey, unshareKey } from "./api-key.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIN_NODE = 20;

function step(title) {
    console.log(`\n▸ ${title}`);
}

function fail(message) {
    console.error(`\n✗ ${message}`);
    process.exit(1);
}

/** Runs an npm command, through the npm that launched this script when there is one (no shell needed). */
function npm(...args) {
    const script = process.env.npm_execpath;
    const result = script
        ? spawnSync(process.execPath, [script, ...args], { cwd: root, stdio: "inherit" })
        : spawnSync("npm", args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
    if (result.status !== 0) fail(`"npm ${args.join(" ")}" failed.`);
}

async function confirm(question) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await terminal.question(`${question} [y/N] `);
    terminal.close();
    return /^y(es)?$/i.test(answer.trim());
}

const major = Number(process.versions.node.split(".")[0]);
if (major < MIN_NODE) fail(`Node.js ${MIN_NODE} or newer is required (found ${process.versions.node}).`);

step("Installing dependencies");
npm("install");

step("Building");
npm("run", "build");

step("Adding the `pclaude` command to your PATH (npm link)");
npm("link");

if (existsSync(join(root, ".git"))) {
    step("Enabling the version bump hook (each commit raises the patch version)");
    spawnSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: root, stdio: "inherit" });
}

step("Checking the API key");
const keys = await import("../dist/core/config/api-key.js");
const shared = keys.sharedApiKey();
const key = keys.apiKey();
const status = key ? await checkKey(key) : "missing";
if (status === "valid") console.log("API key found and accepted.");
else if (status === "unknown") console.log("API key found, but not checked (the API could not be reached).");
else {
    console.log(key ? "The Claude Platform rejects your API key." : "pclaude has no API key yet.");
    if (!process.stdin.isTTY || !(await askForKey(keys.saveApiKey))) console.log(`\n${keys.API_KEY_HELP}`);
}

// a key of the user's own for other programs, different from pclaude's, is left alone
if (shared && shared === key) {
    console.log("\nThis key is in ANTHROPIC_API_KEY, which every program sees: Claude Code can use it too, and spend your API credits instead of your plan.");
    if (!process.stdin.isTTY) console.log("Run npm run setup in a terminal to keep it for pclaude only.");
    else if (await confirm("Keep it for pclaude only, and remove the variable?")) {
        if (!keys.ownApiKey() && status !== "rejected") keys.saveApiKey(shared);
        const place = unshareKey(shared, keys.registryApiKey());
        console.log(place ? `Removed from ${place}. Restart the programs that are open (terminals, editors, Codex...): they still have it.` : "pclaude has its own copy. ANTHROPIC_API_KEY was not set where this setup puts it: remove it where you set it.");
    }
}

step("Teaching your other agents to use pclaude (a skill)");
const { installSkill, SKILL_PATHS, skillState } = await import("../dist/core/skill.js");
const outdated = SKILL_PATHS.filter((path) => skillState(root, path) !== "current");
if (outdated.length === 0) console.log(`Already in:\n  ${SKILL_PATHS.join("\n  ")}`);
else if (!process.stdin.isTTY) console.log("Skipped: run npm run setup in a terminal to add it.");
else {
    console.log("Claude Code, Codex, Copilot CLI, Gemini CLI, OpenCode... read it from these folders:");
    for (const path of outdated) console.log(`  ${path}${skillState(root, path) === "different" ? " (has another version, or one you edited: it will be replaced)" : ""}`);
    if (await confirm("Add it there?")) {
        for (const path of outdated) installSkill(root, path);
        console.log("Added. Agents see it in new sessions.");
    }
}

console.log("\n✓ Done. Open a new terminal, go to any project folder and run: pclaude");
