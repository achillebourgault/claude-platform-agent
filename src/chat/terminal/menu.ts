import type * as readline from "node:readline";
import { accent, bold, dim, green, magenta } from "../../core/ui/style.js";
import { fit, visibleWidth, wrap } from "../../core/ui/text.js";

export interface SelectOption {
    label: string;
    description?: string;
    /** Highlighted text shown before the description (a model version, for instance). */
    lead?: string;
    /** Marks the value that is in use right now. */
    current?: boolean;
}

/** A value adjusted with ← → under the options (the reasoning effort in the model menu). */
export interface SelectSlider {
    /** Values allowed for the highlighted option. */
    values(optionIndex: number): string[];
    initial: string;
    render(value: string): string;
}

export interface SelectSpec {
    title: string;
    context?: string[];
    options: SelectOption[];
    multi?: boolean;
    /** Label of a last row that asks for free text. */
    other?: string;
    /** Index of the option highlighted when the menu opens. */
    initial?: number;
    slider?: SelectSlider;
}

export interface SelectResult {
    picked: number[];
    other?: string;
    slider?: string;
}

/** An open menu: its spec plus what the user did so far. */
export interface SelectModal {
    spec: SelectSpec;
    cursor: number;
    checked: Set<number>;
    slider?: string;
    resolve: (result: SelectResult | null) => void;
}

const MAX_LABEL_WIDTH = 30;
const MAX_CONTEXT_ROWS = 6;

function rowCount(modal: SelectModal): number {
    return modal.spec.options.length + (modal.spec.other ? 1 : 0);
}

/** After the cursor moved: keep the slider on a value the highlighted option supports. */
function fitSlider(modal: SelectModal): void {
    if (modal.slider === undefined) return;
    const values = modal.spec.slider?.values(modal.cursor) ?? [];
    if (values.length > 0 && !values.includes(modal.slider)) modal.slider = values[values.length - 1]!;
}

function finish(modal: SelectModal, picked: number[]): void {
    modal.resolve({ picked, ...(modal.slider ? { slider: modal.slider } : {}) });
}

function toggle(modal: SelectModal, index: number): void {
    if (!modal.checked.delete(index)) modal.checked.add(index);
}

const move = (step: number) => (modal: SelectModal) => {
    const rows = rowCount(modal);
    modal.cursor = (modal.cursor + step + rows) % rows;
    fitSlider(modal);
};

const slide = (step: number) => (modal: SelectModal) => {
    const values = modal.spec.slider?.values(modal.cursor);
    if (!values || modal.slider === undefined) return;
    const at = Math.max(0, values.indexOf(modal.slider));
    modal.slider = values[Math.max(0, Math.min(values.length - 1, at + step))] ?? modal.slider;
};

/** Called when the free-text row is chosen. */
type AskOther = (modal: SelectModal) => void;

function confirm(modal: SelectModal, askOther: AskOther): void {
    const { spec } = modal;
    if (spec.other && modal.cursor === spec.options.length) return askOther(modal);
    if (spec.multi && modal.checked.size > 0) return finish(modal, [...modal.checked].sort((a, b) => a - b));
    finish(modal, [modal.cursor]);
}

const KEY_ACTIONS: Record<string, (modal: SelectModal, askOther: AskOther) => void> = {
    escape: (modal) => modal.resolve(null),
    left: slide(-1),
    right: slide(1),
    up: move(-1),
    down: move(1),
    tab: move(1),
    space: (modal) => {
        if (modal.spec.multi && modal.cursor < modal.spec.options.length) toggle(modal, modal.cursor);
    },
    return: confirm,
};

export function handleSelectKey(modal: SelectModal, str: string | undefined, key: readline.Key, askOther: AskOther): void {
    const action = KEY_ACTIONS[key.name ?? ""];
    if (action) return action(modal, askOther);
    if (!str || !/^[1-9]$/.test(str)) return;
    const index = Number(str) - 1;
    if (index >= modal.spec.options.length) return;
    if (!modal.spec.multi) return finish(modal, [index]);
    modal.cursor = index;
    toggle(modal, index);
}

function optionRow(modal: SelectModal, index: number, labelWidth: number, width: number): string[] {
    const { spec } = modal;
    const isOther = index >= spec.options.length;
    const selected = modal.cursor === index;
    const option: SelectOption = isOther ? { label: spec.other ?? "Other…" } : spec.options[index]!;
    const numberWidth = String(spec.options.length).length;
    const box = spec.multi && !isOther ? (modal.checked.has(index) ? green("◉ ") : dim("○ ")) : "";
    const pointer = selected ? accent("❯ ") : "  ";
    const number = isOther ? " ".repeat(numberWidth + 2) : `${String(index + 1).padStart(numberWidth)}. `;
    const mark = option.current ? " " + magenta("✔") : "";
    const hasDescription = Boolean(option.lead || option.description);
    const title = selected ? green(bold(number + option.label)) : dim(number) + option.label;
    const padding = hasDescription ? " ".repeat(Math.max(0, labelWidth - visibleWidth(option.label + mark))) : "";
    const left = pointer + box + title + mark + padding;
    if (!hasDescription) return [fit(left, width)];

    const text = [option.lead ? accent(option.lead) : "", option.description ? dim(option.description) : ""].filter(Boolean).join(dim(" · "));
    const indent = visibleWidth(pointer + box + number) + labelWidth + 2;
    const body = wrap(text, Math.max(20, width - indent), "", " ".repeat(indent));
    return [fit(left + "  " + body[0]!, width), ...body.slice(1).map((more) => fit(more, width))];
}

/** The menu as terminal rows: title, context, numbered options, slider and key hints. */
export function renderSelect(modal: SelectModal, width: number): string[] {
    const { spec } = modal;
    const rows: string[] = [dim("─".repeat(width)), bold(spec.title)];
    for (const text of spec.context ?? []) rows.push(...wrap(dim(text), width, "", "").slice(0, MAX_CONTEXT_ROWS));
    rows.push("");
    const labelWidth = Math.min(MAX_LABEL_WIDTH, Math.max(0, ...spec.options.map((o) => visibleWidth(o.label) + (o.current ? 2 : 0))));
    for (let i = 0; i < rowCount(modal); i++) rows.push(...optionRow(modal, i, labelWidth, width));
    if (spec.slider && modal.slider !== undefined) rows.push("", `${accent(spec.slider.render(modal.slider))}  ${dim("←/→ to adjust")}`);
    rows.push("", dim(spec.multi ? "↑↓ choose · Space toggle · Enter confirm · Esc cancel" : "Enter confirm · ↑↓ choose · Esc cancel"));
    return rows;
}
