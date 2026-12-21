import { decompileTemplates } from "../decompiler/decompiler.ts";
import { parseClientTemplateArray } from "../decompiler/templateInput.ts";

import { writeFile } from "node:fs/promises";

type JsonObject = Record<string, unknown>;

type ApiResponse = {
    id: number;
    type: "RESPONSE";
    success: boolean;
    data: JsonObject;
};

const CONNECT_TIMEOUT_MS = 10_000;
const AUTH_TIMEOUT_MS = 5 * 60_000;
const SCAN_TIMEOUT_MS = 5 * 60_000;
const READ_TIMEOUT_MS = 30 * 60_000;

class ClientModApi {
    private nextId = 1;
    private readonly pending = new Map<number, {
        resolve: (response: ApiResponse) => void;
        reject: (error: Error) => void;
        timeout: ReturnType<typeof setTimeout>;
    }>();

    private constructor(private readonly socket: WebSocket) {
        socket.addEventListener("message", event => this.onMessage(event));
        socket.addEventListener("close", () => this.rejectPending(new Error("Terracotta Client disconnected")));
        socket.addEventListener("error", () => this.rejectPending(new Error("Terracotta Client WebSocket failed")));
    }

    static connect(url: string): Promise<ClientModApi> {
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(url);
            const timeout = setTimeout(() => {
                socket.close();
                reject(new Error(`Timed out connecting to Terracotta Client at ${url}`));
            }, CONNECT_TIMEOUT_MS);
            socket.addEventListener("open", () => {
                clearTimeout(timeout);
                resolve(new ClientModApi(socket));
            }, { once: true });
            socket.addEventListener("error", () => {
                clearTimeout(timeout);
                reject(new Error(
                    `Could not connect to Terracotta Client at ${url}. `
                    + "Launch Minecraft, join the DiamondFire plot, and ensure the client API is enabled.",
                ));
            }, { once: true });
        });
    }

    request(method: string, data: JsonObject, timeoutMs: number): Promise<ApiResponse> {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`Timed out waiting for ${method}`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timeout });
            this.socket.send(JSON.stringify({ id, type: "REQUEST", method, data }));
        });
    }

    close() {
        this.socket.close();
    }

    private onMessage(event: MessageEvent) {
        let message: unknown;
        try {
            message = JSON.parse(String(event.data));
        } catch {
            return;
        }
        if (!isObject(message) || message.type !== "RESPONSE" || typeof message.id !== "number") return;
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timeout);

        const data = isObject(message.data) ? message.data : {};
        if (message.success !== true) {
            const code = typeof data.error_code === "string" ? ` (${data.error_code})` : "";
            const detail = typeof data.error_message === "string" ? data.error_message : "Unknown client error";
            pending.reject(new Error(`${detail}${code}`));
            return;
        }
        pending.resolve(message as ApiResponse);
    }

    private rejectPending(error: Error) {
        for (const { reject, timeout } of this.pending.values()) {
            clearTimeout(timeout);
            reject(error);
        }
        this.pending.clear();
    }
}

function isObject(value: unknown): value is JsonObject {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function decompileClientTemplates(templates: unknown): { source: string; warnings: string[] } {
    const parsed = parseClientTemplateArray(templates);
    return decompileTemplates([{ file: "current plot", input: parsed }]);
}

function reportTemplateFailures(failures: unknown, status: (message: string) => void) {
    if (!Array.isArray(failures) || failures.length === 0) return;

    status(`DiamondFire could not serialize ${failures.length} oversized template${failures.length === 1 ? "" : "s"}:`);
    for (const failure of failures) {
        if (!isObject(failure)) {
            status(`  - ${String(failure)}`);
            continue;
        }
        const type = typeof failure.type === "string" ? failure.type : "UNKNOWN";
        const name = typeof failure.name === "string" ? failure.name : "unnamed";
        const position = [failure.x, failure.y, failure.z].every(value => typeof value === "number")
            ? ` at (${failure.x}, ${failure.y}, ${failure.z})`
            : "";
        status(`  - ${type} ${name}${position}`);
    }
    status("Split those lines into smaller templates in DiamondFire, then rerun decompile-plot to include them.");
}

export async function decompileCurrentPlot(
    url = "ws://127.0.0.1:39893",
    status: (message: string) => void = message => process.stderr.write(message + "\n"),
): Promise<{ source: string; warnings: string[] }> {
    const api = await ClientModApi.connect(url);
    try {
        status("Connected to Terracotta Client. Approve the EDIT_CODE request in Minecraft...");
        await api.request("REQUEST_TOKEN", {
            app_name: "Terracotta plot decompiler",
            permissions: ["EDIT_CODE"],
            lifetime: "SESSION",
        }, AUTH_TIMEOUT_MS);

        status("Scanning the current plot...");
        await api.request("RESCAN_PLOT", {}, SCAN_TIMEOUT_MS);

        status("Reading plot templates; stay in Dev Mode and do not leave the plot...");
        const response = await api.request("READ_PLOT_TEMPLATES", {}, READ_TIMEOUT_MS);
        const templates = response.data.templates;
        reportTemplateFailures(response.data.failures, status);
        const count = Array.isArray(templates) ? templates.length : 0;
        status(`Read ${count} template${count === 1 ? "" : "s"}; decompiling...`);
        const parsed = parseClientTemplateArray(templates);
        const file = `${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
        await writeFile(file, JSON.stringify(parsed), { encoding: "utf8", flag: "wx" });
        status(`Saved templates to ${file}`);
        return decompileTemplates([{ file: "current plot", input: parsed }]);
    } finally {
        api.close();
    }
}
