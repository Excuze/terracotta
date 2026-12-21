import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { parseClientTemplateArray } from "../src/decompiler/templateInput.ts";

Deno.test("decode client-mod template strings", async () => {
    const paths = [
        "tests/fixtures/diamondfire/join.json",
        "tests/fixtures/diamondfire/testfunc.json",
    ];
    const templates = await Promise.all(paths.map(async path => JSON.stringify({
        version: 1,
        name: path,
        code: gzipSync(Buffer.from(await Deno.readTextFile(path))).toString("base64"),
    })));

    const parsed = parseClientTemplateArray(templates);
    assert.equal(parsed.length, 2);
    assert.equal((parsed[0] as { blocks: { action: string }[] }).blocks[0].action, "Join");
    assert.equal((parsed[1] as { blocks: { data: string }[] }).blocks[0].data, "testfunc");
});

Deno.test("reject malformed client-mod template responses", () => {
    assert.throws(() => parseClientTemplateArray({ templates: [] }), /invalid templates array/);
    assert.throws(() => parseClientTemplateArray(["not json"]), /Could not decode template 1/);
});
