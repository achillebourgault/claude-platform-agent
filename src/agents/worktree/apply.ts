import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git, run, runList, runText } from "./git.js";
import type { WorktreeInfo } from "../types.js";
import { appliedRef, liveTrees } from "./worktree.js";

type ApplyResult =
    | { kind: "nothing" }
    | { kind: "refused"; conflicts: string[] }
    | { kind: "applied"; files: number; merged: string[]; conflicts: string[] };

interface Piece {
    file: string;
    patch: Buffer;
}

const PLAIN = ["--no-renames", "--no-ext-diff"];

/** The changes as one patch per file. Git writes two for a file that changes type (to a symbolic link, say): they stay together. */
function readPieces(cwd: string, from: string, to: string): Piece[] {
    const patch = run(cwd, ["diff", "--binary", "--full-index", "--no-color", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", ...PLAIN, from, to]);
    const starts: number[] = [];
    for (let at = patch.indexOf("diff --git "); at !== -1; at = patch.indexOf("diff --git ", at + 1)) {
        if (at === 0 || patch[at - 1] === 0x0a) starts.push(at);
    }
    const listed = runList(cwd, ["diff", "--name-status", "-z", ...PLAIN, from, to]);
    const pieces: Piece[] = [];
    let next = 0;
    for (let i = 0; i + 1 < listed.length; i += 2) {
        const start = starts[next];
        next += listed[i] === "T" ? 2 : 1;
        pieces.push({ file: listed[i + 1]!, patch: patch.subarray(start, starts[next] ?? patch.length) });
    }
    if (next !== starts.length) throw new Error(`Cannot read the changes: git listed ${pieces.length} files in ${starts.length} patches.`);
    return pieces;
}

const patchOf = (pieces: Piece[]): Buffer => Buffer.concat(pieces.map((piece) => piece.patch));

/** The pieces that do not apply to the checkout as it is. */
function failingPieces(repo: string, pieces: Piece[]): Piece[] {
    const applies = (patches: Piece[]): boolean => git(repo, ["apply", "--check", "--whitespace=nowarn", "-"], { input: patchOf(patches) }).code === 0;
    return applies(pieces) ? [] : pieces.filter((piece) => !applies([piece]));
}

const isBinary = (content: Buffer | undefined): boolean => content?.subarray(0, 8000).includes(0) ?? false;

/** A file as git stores it: what its clean filters (line endings) make of the working copy. */
function storedForm(repo: string, file: string, target: string): Buffer {
    return run(repo, ["cat-file", "blob", runText(repo, ["hash-object", "-w", `--path=${file}`, "--", target])]);
}

function writeWorkingFile(repo: string, file: string, target: string, content: Buffer): void {
    const blob = runText(repo, ["hash-object", "-w", "--stdin", `--path=${file}`], { input: content });
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, run(repo, ["cat-file", "--filters", `--path=${file}`, blob]));
}

/** Merges the agent's version of one file into the checkout; false for a conflict. Binary and deleted files are left as they are here. */
function mergeFile(repo: string, id: string, from: string, to: string, file: string): boolean {
    const target = join(repo, file);
    const blobAt = (tree: string): Buffer | undefined => {
        const { code, stdout } = git(repo, ["cat-file", "blob", `${tree}:${file}`]);
        return code === 0 ? stdout : undefined;
    };
    const base = blobAt(from);
    const theirs = blobAt(to);
    const ours = existsSync(target) ? storedForm(repo, file, target) : undefined;
    if (!theirs) {
        if (ours && !base?.equals(ours)) return false;
        rmSync(target, { force: true });
        return true;
    }
    if (!ours) {
        writeWorkingFile(repo, file, target, theirs);
        return !base;
    }
    if (ours.equals(theirs)) return true;
    if ([ours, theirs, base].some(isBinary)) return false;
    const scratch = mkdtempSync(join(tmpdir(), "pclaude-merge-"));
    try {
        const paths = Object.entries({ ours, base: base ?? Buffer.alloc(0), theirs }).map(([name, content]) => {
            writeFileSync(join(scratch, name), content);
            return join(scratch, name);
        });
        const { code, stdout, stderr } = git(repo, ["merge-file", "-p", "-L", "here", "-L", "base", "-L", `agent ${id}`, ...paths]);
        if (code < 0 || code > 127) throw new Error(`git merge-file failed on ${file}: ${stderr}`); // otherwise, the number of conflicts
        writeWorkingFile(repo, file, target, stdout);
        return code === 0;
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

/**
 * Puts what the agent changed since the last apply into the user's checkout, as uncommitted changes. Without
 * `threeWay`, nothing is touched unless everything applies. Never commits, never moves the index or the branch.
 */
export function applyChanges(id: string, info: WorktreeInfo, threeWay: boolean): ApplyResult {
    const { applied, current } = liveTrees(id, info);
    if (applied === current) return { kind: "nothing" };
    const pieces = readPieces(info.path, applied, current);
    const failing = failingPieces(info.repo, pieces);
    if (failing.length > 0 && !threeWay) return { kind: "refused", conflicts: failing.map((piece) => piece.file) };
    const clean = pieces.filter((piece) => !failing.includes(piece));
    if (clean.length > 0) run(info.repo, ["apply", "--whitespace=nowarn", "-"], { input: patchOf(clean) });
    const merged: string[] = [];
    const conflicts: string[] = [];
    for (const { file } of failing) (mergeFile(info.repo, id, applied, current, file) ? merged : conflicts).push(file);
    run(info.path, ["update-ref", appliedRef(id), current]);
    return { kind: "applied", files: pieces.length, merged, conflicts };
}
