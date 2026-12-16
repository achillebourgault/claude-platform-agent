import { randomUUID } from "node:crypto";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { imagesIn } from "../ui/clipboard.js";

/** A message with the images pasted in it. */
export function userMessage(text: string, priority?: SDKUserMessage["priority"], uuid = randomUUID()): SDKUserMessage {
    const images = imagesIn(text).map((data) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data } }));
    const content = images.length === 0 ? text : [...images, { type: "text" as const, text }];
    return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, ...(priority ? { priority } : {}), uuid };
}

/** Async queue of user messages, so several can be sent while the agent is working. */
export class InputQueue implements AsyncIterable<SDKUserMessage> {
    private readonly items: SDKUserMessage[] = [];
    private closed = false;
    private wake: () => void = () => undefined;

    push(message: SDKUserMessage): void {
        if (!this.closed) this.items.push(message);
        this.wake();
    }

    /** Ends the iteration once the messages already there are read. */
    close(): void {
        this.closed = true;
        this.wake();
    }

    async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
        for (;;) {
            const next = this.items.shift();
            if (next) yield next;
            else if (this.closed) return;
            else await new Promise<void>((resolve) => (this.wake = resolve));
        }
    }
}
