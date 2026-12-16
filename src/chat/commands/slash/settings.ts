import { EFFORTS, MODEL_ALIASES, PERMISSION_MODES, parseAutoCompact, parseEffort, parseModel, parsePermissionMode, prettyModel } from "../../../core/config/models.js";
import { compact } from "../../../core/format.js";
import type { Session } from "../../session/session.js";
import { dim, hl, line } from "../../../core/ui/style.js";
import type { Terminal } from "../../terminal/terminal.js";
import { displayConfig } from "../../../core/cli/config.js";
import { folder } from "../../../core/cli/options.js";
import type { CommandContext, SlashCommand } from "./command.js";

const EFFORT_HINTS: Record<string, string> = {
    low: "fast and cheap",
    medium: "balanced",
    high: "deep reasoning",
    xhigh: "very deep reasoning",
    max: "maximum, slowest and most expensive",
};

const EFFORT_GLYPHS: Record<string, string> = { low: "○", medium: "◐", high: "◕", xhigh: "●", max: "◉" };

const MODE_HINTS: Record<string, string> = {
    default: "asks before sensitive actions",
    acceptEdits: "accepts file edits, asks for the rest",
    plan: "plans without changing anything",
    dontAsk: "denies anything not pre-approved",
    auto: "a classifier decides automatically",
    bypassPermissions: "runs everything without asking",
};

/** A menu of plain values; undefined when the current one is kept. */
async function pickValue(term: Terminal, title: string, values: readonly string[], current: string, hints: Record<string, string>): Promise<string | undefined> {
    const picked = await term.choose({
        title,
        initial: Math.max(0, values.indexOf(current)),
        context: [`current: ${current}`],
        options: values.map((value) => ({ label: `${value}${value === current ? " (current)" : ""}`, description: hints[value] ?? "" })),
    });
    if (picked === undefined) line(dim("Kept ") + hl(current));
    return picked === undefined ? undefined : values[picked];
}

interface ModelChoice {
    value: string;
    label: string;
    lead?: string;
    description?: string;
    levels: readonly string[];
}

/** The SDK's model list, or the known aliases when it is not available yet. */
async function modelChoices(session: Session): Promise<ModelChoice[]> {
    const models = await session.listModels();
    if (models.length === 0) return MODEL_ALIASES.map((value) => ({ value, label: prettyModel(value), levels: EFFORTS }));
    return models.map((m) => {
        // SDK descriptions read "Lead · details": the lead gets a column of its own in the menu
        const [lead, ...details] = m.description.split(" · ");
        const text = details.length > 0 ? { lead, description: details.join(" · ") } : { description: m.description };
        return { value: m.value, label: m.displayName, ...text, levels: m.supportedEffortLevels?.length ? m.supportedEffortLevels : EFFORTS };
    });
}

async function model({ session, term, arg }: CommandContext): Promise<void> {
    if (arg) {
        await session.setModel(parseModel(arg));
        return line(dim("model → ") + hl(session.modelLabel()) + dim(` (${session.effort}). Make it the default: pclaude config set model ${arg}`));
    }
    const choices = await modelChoices(session);
    const picked = await term.select({
        title: "Select model",
        context: ["Your pick applies to this conversation. Make it the default with: pclaude config set model <name>"],
        initial: Math.max(0, choices.findIndex((c) => c.value === session.model)),
        options: choices.map(({ value, label, lead, description }) => ({ label, lead, description, current: value === session.model })),
        slider: {
            values: (i) => [...(choices[i]?.levels ?? EFFORTS)],
            initial: session.effort,
            render: (v) => `${EFFORT_GLYPHS[v]} ${v.charAt(0).toUpperCase() + v.slice(1)} effort${v === session.effort ? " (current)" : ""}`,
        },
    });
    if (!picked) return line(dim("Kept model as ") + hl(session.modelLabel()) + dim(` (${session.effort})`));
    const { value } = choices[picked.picked[0]!]!;
    if (value !== session.model) await session.setModel(value);
    if (picked.slider && picked.slider !== session.effort) await session.setEffort(parseEffort(picked.slider));
    line(dim("Set model to ") + hl(session.modelLabel()) + dim(" (") + hl(session.effort) + dim("). Switching models or effort starts from a cold prompt cache."));
}

async function effort({ session, term, arg }: CommandContext): Promise<void> {
    const levels = arg ? EFFORTS : ((await modelChoices(session)).find((c) => c.value === session.model)?.levels ?? EFFORTS);
    const target = arg || (await pickValue(term, "Reasoning effort", levels, session.effort, EFFORT_HINTS));
    if (!target) return;
    await session.setEffort(parseEffort(target));
    line(dim("effort → ") + hl(session.effort) + dim(`. Make it the default: pclaude config set effort ${session.effort}. Changing effort invalidates part of the prompt cache.`));
}

async function permissions({ session, term, arg }: CommandContext): Promise<void> {
    const target = arg || (await pickValue(term, "Permissions", PERMISSION_MODES, session.permissionMode, MODE_HINTS));
    if (!target) return;
    const mode = parsePermissionMode(target);
    if (mode === "bypassPermissions" && session.permissionMode !== mode) {
        const sure = await term.choose({
            title: "Run everything without asking?",
            context: ["Every command, edit and tool runs without a permission check, until you change the mode."],
            options: [{ label: "No, keep " + session.permissionMode }, { label: "Yes, bypass permissions" }],
        });
        if (sure !== 1) return line(dim("Kept ") + hl(session.permissionMode));
    }
    await session.setPermissionMode(mode);
    line(dim("permissions → ") + hl(session.permissionMode));
}

async function plan({ session }: CommandContext): Promise<void> {
    await session.setPermissionMode("plan");
    line(dim("permissions → plan (nothing is modified until you approve the plan). Shift+Tab cycles the modes."));
}

function autocompact({ session, arg }: CommandContext): void {
    const label = (): string => (session.autoCompact > 0 ? `${compact(session.autoCompact)} tokens` : "auto");
    if (!arg) return line(dim(`auto-compact: ${label()} · usage: /autocompact 300k (100k to 1m) or /autocompact auto`));
    session.autoCompact = parseAutoCompact(arg);
    session.reload();
    line(dim(`auto-compact set to ${label()} (save it with: pclaude config set auto-compact ${arg})`));
}

function addDir({ session, addDirs, arg }: CommandContext): void {
    if (!arg) throw new Error("Usage: /add-dir <folder>");
    const dir = folder("/add-dir", arg);
    if (!addDirs.includes(dir)) addDirs.push(dir);
    session.reload();
    line(dim(`added ${dir} (session reloaded to apply it)`));
}

export const SETTINGS_COMMANDS: readonly SlashCommand[] = [
    { name: "model", description: "Change the model (menu, or /model <name>)", run: model },
    { name: "effort", description: "Change the reasoning effort (menu, or /effort <level>)", run: effort },
    { name: "autocompact", description: "Set the auto-compact size (/autocompact 400k, 1m or auto)", run: autocompact },
    { name: "permissions", aliases: ["mode"], description: "Change the permission mode (menu, or /permissions <mode>)", run: permissions },
    { name: "plan", description: "Switch to plan mode", run: plan },
    { name: "add-dir", description: "Give the agent access to another folder", run: addDir },
    { name: "config", description: "Show the saved configuration", run: displayConfig },
];
