import { execFile, spawn } from "node:child_process";

/** Copies text to the system clipboard (clip on Windows, pbcopy on macOS, xclip on Linux). */
export function copyToClipboard(text: string): Promise<boolean> {
    const commands: Partial<Record<NodeJS.Platform, [string, string[]]>> = { win32: ["clip", []], darwin: ["pbcopy", []] };
    const [file, args] = commands[process.platform] ?? ["xclip", ["-selection", "clipboard"]];
    return new Promise((resolve) => {
        const child = spawn(file, args, { stdio: ["pipe", "ignore", "ignore"] });
        child.on("error", () => resolve(false));
        child.on("close", (code) => resolve(code === 0));
        child.stdin.end(Buffer.from(text, process.platform === "win32" ? "utf16le" : "utf8"));
    });
}

/** The standard output of a command, or undefined when it fails or prints nothing. */
function run(file: string, args: string[]): Promise<Buffer | undefined> {
    return new Promise((resolve) => {
        execFile(file, args, { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
            resolve(error || stdout.length === 0 ? undefined : stdout);
        });
    });
}

const WINDOWS_IMAGE_SCRIPT = [
    "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
    "$image = [System.Windows.Forms.Clipboard]::GetImage()",
    "if ($image) { $stream = New-Object System.IO.MemoryStream; $image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png); [Convert]::ToBase64String($stream.ToArray()) }",
].join("; ");

/** The image on the system clipboard as a PNG in base64, or undefined when there is none. */
async function readImage(): Promise<string | undefined> {
    if (process.platform === "win32") return (await run("powershell", ["-NoProfile", "-STA", "-Command", WINDOWS_IMAGE_SCRIPT]))?.toString("utf8").trim() || undefined;
    const bytes = process.platform === "darwin" ? await run("pngpaste", ["-"]) : await run("xclip", ["-selection", "clipboard", "-t", "image/png", "-o"]);
    return bytes?.toString("base64");
}

/** The images pasted so far; "[Image #n]" in a message stands for the n-th. */
const images: string[] = [];

/** Keeps the image of the clipboard and returns its placeholder for the message, or undefined when there is none. */
export async function pasteImage(): Promise<string | undefined> {
    const image = await readImage();
    return image && `[Image #${images.push(image)}]`;
}

/** The images (PNG, base64) whose placeholder is still in the text of the message being sent. */
export function imagesIn(text: string): string[] {
    return [...text.matchAll(/\[Image #(\d+)\]/g)].flatMap((match) => images[Number(match[1]) - 1] ?? []);
}
