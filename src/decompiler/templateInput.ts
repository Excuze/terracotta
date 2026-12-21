import { Buffer } from "node:buffer";
import { gunzipSync } from "node:zlib";

const maxDecodedBytes = 16 * 1024 * 1024;
const maxEncodedLength = 4 * Math.ceil(maxDecodedBytes / 3);

/** Read raw template JSON or the hypercube:codetemplatedata value from a template item. */
export function parseTemplateInput(text: string): unknown {
    let input = text.replace(/^\uFEFF/, "").trim();
    if (input.startsWith("'") && input.endsWith("'")) input = input.slice(1, -1);
    const json = JSON.parse(input);
    const unwrap = (entry: unknown): unknown => {
        if (entry === null || typeof entry !== "object" || !("code" in entry) || "blocks" in entry) {
            return entry;
        }
        const { code } = entry;
        if (typeof code !== "string" || !code.length || code.length > maxEncodedLength
            || code.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(code)) {
            throw new Error("template item code must be valid base64");
        }
        try {
            const raw = gunzipSync(Buffer.from(code, "base64"), { maxOutputLength: maxDecodedBytes });
            return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`invalid compressed template item code: ${message}`);
        }
    };
    return Array.isArray(json) ? json.map(unwrap) : unwrap(json);
}

/** Decode the array of codetemplatedata strings returned by Terracotta Client. */
export function parseClientTemplateArray(templates: unknown): unknown[] {
    if (!Array.isArray(templates) || templates.some(template => typeof template !== "string")) {
        throw new Error("Terracotta Client returned an invalid templates array");
    }
    return templates.map((template, index) => {
        try {
            return parseTemplateInput(template);
        } catch (error) {
            throw new Error(
                `Could not decode template ${index + 1}: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    });
}
