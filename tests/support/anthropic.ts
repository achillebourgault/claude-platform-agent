import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface ToolUse {
    name: string;
    input: Record<string, unknown>;
}

/** Lets a test keep a reply open until it decides: `reached` says the server is holding it. */
export class Gate {
    readonly reached: Promise<void>;
    private readonly released: Promise<void>;
    private reach!: () => void;
    private open!: () => void;

    constructor() {
        this.reached = new Promise((resolve) => (this.reach = resolve));
        this.released = new Promise((resolve) => (this.open = resolve));
    }

    release(): void {
        this.open();
    }

    /** Server side: announces that the reply is held, and resumes once released. */
    async hold(): Promise<void> {
        this.reach();
        await this.released;
    }
}

export type Reply =
    | { text?: string; tools?: ToolUse[]; hold?: Gate }
    | { error: { status: number; type: string; message: string } };

type Block = { type: string; text?: string; tool_use_id?: string; content?: unknown; is_error?: boolean; name?: string; input?: unknown };
interface Message {
    role: string;
    content: string | Block[];
}
interface MessagesBody {
    model: string;
    stream?: boolean;
    messages: Message[];
    system?: unknown;
    tools?: { name: string }[];
}

const textOf = (content: unknown): string => {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return (content as Block[]).map((block) => block.text ?? "").join("\n");
};

/** One call of the Messages API, with the questions a test asks about it. */
export class ApiRequest {
    constructor(
        readonly body: MessagesBody,
        readonly headers: IncomingHttpHeaders,
    ) {}

    get model(): string {
        return this.body.model;
    }

    /** What the person typed, in order, without the reminders the harness adds around it and without tool results. */
    get userTexts(): string[] {
        const texts: string[] = [];
        for (const message of this.body.messages) {
            if (message.role !== "user") continue;
            const blocks = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
            for (const block of blocks) {
                if (block.type === "text" && block.text && !block.text.startsWith("<system-reminder>")) texts.push(block.text);
            }
        }
        return texts;
    }

    get lastUserText(): string {
        return this.userTexts.at(-1) ?? "";
    }

    /** Results of tools the model asked for, across the whole conversation. */
    get toolResults(): { id: string; text: string; isError: boolean }[] {
        return this.body.messages.flatMap((message) =>
            typeof message.content === "string"
                ? []
                : message.content.filter((block) => block.type === "tool_result").map((block) => ({ id: block.tool_use_id ?? "", text: textOf(block.content), isError: block.is_error === true })),
        );
    }

    /** True when the last thing the model is answering is a tool result: it is in the middle of a task. */
    get afterTool(): boolean {
        const last = this.body.messages.filter((message) => message.role === "user").at(-1);
        return last !== undefined && typeof last.content !== "string" && last.content.some((block) => block.type === "tool_result");
    }
}

type Rule = { when: (request: ApiRequest) => boolean; reply: Reply | ((request: ApiRequest) => Reply) };

/**
 * A local stand-in for the Anthropic Messages API, in the streaming format the Agent SDK expects.
 * Rules are tried from the latest added; without a match the reply echoes what the person asked.
 */
export class FakeAnthropic {
    readonly requests: ApiRequest[] = [];
    readonly keys: string[] = [];
    aborted = 0;
    private readonly rules: Rule[] = [];
    private readonly sockets = new Set<import("node:net").Socket>();
    private count = 0;

    private constructor(private readonly server: Server) {
        server.on("connection", (socket) => {
            this.sockets.add(socket);
            socket.on("close", () => this.sockets.delete(socket));
        });
    }

    static async start(): Promise<FakeAnthropic> {
        let api!: FakeAnthropic;
        const server = createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on("data", (chunk: Buffer) => chunks.push(chunk));
            request.on("end", () => api.handle(request.method ?? "", request.url ?? "", request.headers, Buffer.concat(chunks).toString("utf8"), response));
        });
        api = new FakeAnthropic(server);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        return api;
    }

    get url(): string {
        return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    }

    on(when: (request: ApiRequest) => boolean, reply: Rule["reply"]): void {
        this.rules.unshift({ when, reply });
    }

    /** Every request gets this reply (or the function's), until another rule matches. */
    always(reply: Rule["reply"]): void {
        this.on(() => true, reply);
    }

    gate(): Gate {
        return new Gate();
    }

    async close(): Promise<void> {
        for (const socket of this.sockets) socket.destroy();
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }

    private handle(method: string, url: string, headers: IncomingHttpHeaders, text: string, response: ServerResponse): void {
        if (method !== "POST" || !url.startsWith("/v1/messages")) {
            response.writeHead(method === "HEAD" ? 200 : 404, { "content-type": "application/json" });
            response.end(method === "HEAD" ? undefined : JSON.stringify({ type: "error", error: { type: "not_found_error", message: `${method} ${url}` } }));
            return;
        }
        const request = new ApiRequest(JSON.parse(text) as MessagesBody, headers);
        this.requests.push(request);
        const key = headers["x-api-key"];
        if (typeof key === "string") this.keys.push(key);
        const rule = this.rules.find((r) => r.when(request));
        const reply: Reply = rule ? (typeof rule.reply === "function" ? rule.reply(request) : rule.reply) : { text: `Echo: ${request.lastUserText}` };
        void this.send(request, reply, response);
    }

    private async send(request: ApiRequest, reply: Reply, response: ServerResponse): Promise<void> {
        if ("error" in reply) {
            response.writeHead(reply.error.status, { "content-type": "application/json" });
            response.end(JSON.stringify({ type: "error", error: { type: reply.error.type, message: reply.error.message } }));
            return;
        }
        const id = `msg_fake_${++this.count}`;
        const tools = (reply.tools ?? []).map((tool, i) => ({ id: `toolu_fake_${this.count}_${i}`, ...tool }));
        const text = reply.text ?? "";
        let open = true;
        response.on("close", () => {
            if (!response.writableEnded) this.aborted++;
            open = false;
        });
        const message = {
            id,
            type: "message",
            role: "assistant",
            model: request.model,
            content: [
                ...(text ? [{ type: "text", text }] : []),
                ...tools.map((tool) => ({ type: "tool_use", id: tool.id, name: tool.name, input: tool.input })),
            ],
            stop_reason: tools.length > 0 ? "tool_use" : "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 5 },
        };
        if (request.body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(message));
            return;
        }
        const event = (name: string, data: object): void => void (open && response.write(`event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`));
        response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        event("message_start", { message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
        let index = 0;
        if (text) {
            event("content_block_start", { index, content_block: { type: "text", text: "" } });
            const half = Math.ceil(text.length / 2);
            event("content_block_delta", { index, delta: { type: "text_delta", text: text.slice(0, half) } });
            await reply.hold?.hold();
            event("content_block_delta", { index, delta: { type: "text_delta", text: text.slice(half) } });
            event("content_block_stop", { index });
            index++;
        } else {
            await reply.hold?.hold();
        }
        for (const tool of tools) {
            event("content_block_start", { index, content_block: { type: "tool_use", id: tool.id, name: tool.name, input: {} } });
            event("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } });
            event("content_block_stop", { index });
            index++;
        }
        event("message_delta", { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
        event("message_stop", {});
        if (open) response.end();
    }
}
