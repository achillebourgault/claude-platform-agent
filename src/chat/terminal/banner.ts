import { homedir } from "node:os";
import { appVersion } from "../../core/config/env.js";
import { bold, dim } from "../../core/ui/style.js";

const paint = (codes: string, glyphs: string): string => `\x1b[${codes}m${glyphs}\x1b[39;49m`;
const body = (glyphs: string): string => paint("38;2;215;119;87", glyphs);
/** The corner of the glyph left uncovered is the black eye. */
const eye = (glyph: string): string => paint("38;2;215;119;87;48;2;0;0;0", glyph);

/** Claude Code's mascot, in its colors. */
const MASCOT = [` ${body("▐")}${eye("▛")}${body("███")}${eye("▛")}${body("█")} `, body("▝▜██████▀"), ` ${body("▝▝")}   ${body("▝▝")} `];

/** Folder with the home directory shortened: C:\Users\me\work → ~\work. */
function shortPath(cwd: string): string {
    const home = homedir();
    return cwd.toLowerCase().startsWith(home.toLowerCase()) ? "~" + cwd.slice(home.length) : cwd;
}

/** Quiet header at the top of the screen: a small mark, then name and version, model, folder. */
export function bannerLines(model: string): string[] {
    const rows = [`${bold("Claude Platform Agent")} ${dim(`v${appVersion()}`)}`, dim(`${model} · API Usage Billing`), dim(shortPath(process.cwd()))];
    return ["", ...MASCOT.map((art, i) => ` ${art}  ${rows[i]}`), ""];
}
