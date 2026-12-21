import assert from "node:assert/strict";
import { gunzipSync, gzipSync } from "node:zlib";

const decoder = new TextDecoder();
const joinPath = "tests/fixtures/diamondfire/join.json";
const functionPath = "tests/fixtures/diamondfire/testfunc.json";

function cli(...args: string[]) {
    return new Deno.Command(Deno.execPath(), {
        args: ["run", "--no-check", "-A", "src/main.ts", ...args],
    }).output();
}

async function compileSource(source: string) {
    const path = await Deno.makeTempFile({ suffix: ".tc" });
    try {
        await Deno.writeTextFile(path, source);
        const compiled = await cli("compile", "--file", path);
        assert.equal(compiled.code, 0, decoder.decode(compiled.stderr));
        return decoder.decode(compiled.stdout).split(/\r?\n/).filter(Boolean).map(line =>
            JSON.parse(gunzipSync(Buffer.from(line, "base64")).toString()),
        );
    } finally {
        await Deno.remove(path);
    }
}

Deno.test("decompile Join and testfunc and recompile to equivalent template blocks", async () => {
    const result = await cli("decompile", joinPath, functionPath);
    assert.equal(result.code, 0, decoder.decode(result.stderr));
    assert.equal(decoder.decode(result.stderr), "");
    const source = decoder.decode(result.stdout);
    assert.match(source, /call testfunc\(s"a name"\);/);
    assert.match(source, /function testfunc\(name: txt\)/);
    assert.match(source, /player\.sendMessage/);

    const actual = await compileSource(source);
    const join = JSON.parse(await Deno.readTextFile(joinPath));
    const func = JSON.parse(await Deno.readTextFile(functionPath));
    // Beta.10 emits duration as a string and does not emit the in-game function hint.
    join.blocks[2].args.items[0].item.data.dur = "1000000";
    func.blocks[0].args.items.splice(1, 1);
    assert.deepEqual(actual, [join, func]);
});

Deno.test("decompile an array of codetemplatedata wrappers returned by the client mod", async () => {
    const path = await Deno.makeTempFile({ suffix: ".json" });
    try {
        const templates = await Promise.all([joinPath, functionPath].map(async inputPath => ({
            version: 1,
            name: inputPath,
            code: gzipSync(Buffer.from(await Deno.readTextFile(inputPath))).toString("base64"),
        })));
        await Deno.writeTextFile(path, JSON.stringify(templates));

        const result = await cli("decompile", path);
        assert.equal(result.code, 0, decoder.decode(result.stderr));
        const source = decoder.decode(result.stdout);
        assert.match(source, /call testfunc\(s"a name"\);/);
        assert.match(source, /function testfunc\(name: txt\)/);
    } finally {
        await Deno.remove(path);
    }
});

Deno.test("preserve location precision and escaped text through a JSON array input", async () => {
    const path = await Deno.makeTempFile({ suffix: ".json" });
    try {
        const loc = { x: -12.3456789, y: 64.125, z: 3.0625, pitch: -17.125, yaw: 92.0625 };
        const message = 'He said "one", then "two".\nA\\B\\C\nDone.';
        const input = { blocks: [
            { id: "block", block: "func", data: "sample", args: { items: [] } },
            ...[["point", { id: "loc", version: 0, data: { isBlock: false, loc } }],
                ["message", { id: "txt", version: 0, data: { name: message } }]].map(([name, item]) => ({
                id: "block", block: "set_var", action: "=", args: { items: [
                    { slot: 0, item: { id: "var", version: 0, data: { scope: "line", name } } },
                    { slot: 1, item },
                ] },
            })),
        ] };
        await Deno.writeTextFile(path, JSON.stringify([input]));
        const result = await cli("decompile", path);
        assert.equal(result.code, 0, decoder.decode(result.stderr));
        const [template] = await compileSource(decoder.decode(result.stdout));
        assert.deepEqual(template.blocks[1].args.items[1].item.data, {
            isBlock: false,
            loc: Object.fromEntries(Object.entries(loc).map(([key, value]) => [key, String(value)])),
        });
        assert.equal(template.blocks[2].args.items[1].item.data.name, message);
    } finally {
        await Deno.remove(path);
    }
});

Deno.test("reject unsupported blocks with a file, template and block number", async () => {
    const path = await Deno.makeTempFile({ suffix: ".json" });
    try {
        const input = JSON.parse(await Deno.readTextFile(joinPath));
        input.blocks[1] = { id: "block", block: "unknown", action: "Example", args: { items: [] } };
        await Deno.writeTextFile(path, JSON.stringify(input));
        const result = await cli("decompile", functionPath, path);
        assert.equal(result.code, 1);
        assert.equal(decoder.decode(result.stdout), "");
        assert.ok(decoder.decode(result.stderr).includes(path));
        assert.match(decoder.decode(result.stderr), /template 1: Join, block 2: unsupported block type unknown/);
    } finally {
        await Deno.remove(path);
    }
});

Deno.test("decompile a quoted item wrapper with a typed dictionary condition", async () => {
    const path = await Deno.makeTempFile({ suffix: ".json" });
    try {
        const input = { blocks: [
            { id: "block", block: "func", data: "probe", args: { items: [] } },
            { id: "block", block: "if_var", action: "DictHasKey", attribute: "NOT", args: { items: [
                { slot: 0, item: { id: "var", version: 0, data: { name: "puzzles", scope: "saved" } } },
                { slot: 1, item: { id: "txt", version: 0, data: { name: "%default" } } },
            ] } },
            { id: "bracket", direct: "open", type: "norm" },
            { id: "block", block: "control", action: "Return", args: { items: [] } },
            { id: "bracket", direct: "close", type: "norm" },
        ] };
        const code = gzipSync(Buffer.from(JSON.stringify(input))).toString("base64");
        await Deno.writeTextFile(path, "'" + JSON.stringify({ version: 2, name: "probe", code }) + "'");
        const result = await cli("decompile", path);
        assert.equal(result.code, 0, decoder.decode(result.stderr));
        const [compiled] = await compileSource(decoder.decode(result.stdout));
        assert.deepEqual(compiled.blocks.slice(1), input.blocks.slice(1));
    } finally {
        await Deno.remove(path);
    }
});

Deno.test("preserve embedded item SNBT and replace unavailable calls with warning comments", async () => {
    const path = await Deno.makeTempFile({ suffix: ".json" });
    try {
        const snbt = '{DF_NBT:5023,count:2b,id:"minecraft:gray_stained_glass_pane",components:{"minecraft:custom_data":{PublicBukkitValues:{"hypercube:button":"%var(pairs)"}},"minecraft:tooltip_display":{hide_tooltip:1b}}}';
        const call = { id: "block", block: "call_func", data: "PairRewardUI", args: { items: [] } };
        const assignment = { id: "block", block: "set_var", action: "=", args: { items: [
            { slot: 0, item: { id: "var", version: 0, data: { name: "menuButton", scope: "line" } } },
            { slot: 1, item: { id: "item", version: 0, data: { item: snbt } } },
        ] } };
        const input = { blocks: [
            { id: "block", block: "func", data: "probe", args: { items: [] } },
            call, assignment, call,
        ] };
        await Deno.writeTextFile(path, JSON.stringify(input));
        const result = await cli("decompile", path);
        assert.equal(result.code, 0, decoder.decode(result.stderr));
        assert.equal(decoder.decode(result.stderr), "WARNING unknown function 'PairRewardUI'\n");
        const source = decoder.decode(result.stdout);
        assert.equal(source.match(/\/\/ WARNING unknown function 'PairRewardUI'/g)?.length, 2);
        const [compiled] = await compileSource(source);
        assert.deepEqual(compiled.blocks.slice(1), [assignment]);
    } finally {
        await Deno.remove(path);
    }
});
