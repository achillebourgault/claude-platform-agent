#!/usr/bin/env node
import { AGENT_COMMANDS } from "./agents/commands/cli.js";
import { configCommand } from "./core/cli/config.js";
import { displayAgentsHelp, displayHelp } from "./core/cli/help.js";
import { parse, parseRun, UsageError } from "./core/cli/options.js";
import { runAgent } from "./chat/commands/run.js";
import { appVersion } from "./core/config/env.js";
import { errorText, plural } from "./core/format.js";
import { installSkill, SKILL_PATHS, skillState } from "./core/skill.js";
import { INSTALL_ROOT, updateInstall } from "./core/update.js";
import { displaySessions } from "./chat/session/history.js";
import { currentReport, printReport } from "./core/spending/report.js";
import { dim, errLine, green, line } from "./core/ui/style.js";

function usageCommand(args: string[]): number {
    const { values } = parse(args, { json: { type: "boolean" } });
    const now = new Date();
    const report = currentReport(now);
    if (values.json) line(JSON.stringify(report, null, 2));
    else printReport(report, now);
    return 0;
}

async function updateCommand(): Promise<number> {
    const before = appVersion();
    line(dim(`Looking for a newer pclaude in ${INSTALL_ROOT}…`));
    const skills = SKILL_PATHS.map((path) => ({ path, state: skillState(INSTALL_ROOT, path) }));
    const outcome = await updateInstall();
    if (!outcome.updated) {
        line(`pclaude ${before} is up to date.`);
        return 0;
    }
    for (const { path, state } of skills) {
        if (state === "current") installSkill(INSTALL_ROOT, path);
        else if (state === "different") line(dim(`${path} was edited and is left as it is. To replace it: npm run setup in ${INSTALL_ROOT}`));
    }
    line(`${green("✓")} pclaude updated from ${before} to ${appVersion()} (${plural(outcome.commits, "new commit")}). Running agents keep the old version until they stop.`);
    return 0;
}

/** Runs the command and returns its exit code. */
async function main(args: string[]): Promise<number> {
    const [name = "", ...rest] = args;
    const agentCommand = Object.hasOwn(AGENT_COMMANDS, name) ? AGENT_COMMANDS[name] : undefined;
    const wantsHelp = rest[0] === "--help" || rest[0] === "-h";
    if (agentCommand && wantsHelp) displayAgentsHelp();
    else if (agentCommand) return agentCommand(rest);
    else if (name === "usage" && !wantsHelp) return usageCommand(rest);
    else if (name === "config" && !wantsHelp) return configCommand(rest);
    else if (name === "update" && rest.length === 0) return updateCommand(); // otherwise it is a word of the prompt
    else if (name === "sessions" && rest.length === 0) await displaySessions(); // otherwise it is a word of the prompt
    else {
        const options = parseRun(args);
        if (options === "help") displayHelp();
        else if (options === "version") line(`claude-platform-agent ${appVersion()}`);
        else return runAgent(options);
    }
    return 0;
}

main(process.argv.slice(2)).then(
    (code) => {
        process.stdout.write("", () => process.exit(code));
    },
    (error: unknown) => {
        const usage = error instanceof UsageError;
        errLine(usage ? `${error.message}\n(run pclaude --help for usage)` : `\nError: ${errorText(error)}`);
        process.exit(usage ? 2 : 1);
    },
);
