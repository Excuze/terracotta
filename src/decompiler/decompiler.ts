import { FunctionDefinition, isFunctionDefinition, isValueDefinition } from "../compiler/namespace/definition.ts";
import { Namespace } from "../compiler/namespace/namespace.ts";
import { KEYWORDS } from "../data/constants.ts";
import * as AD from "../df/actiondump.ts";
import { DFCodeblockName as Block, GameValueTargetType, getCodeblockIdentifier, STRING_LENGTH_LIMIT, tcTypeToDFParamType } from "../df/constants.ts";
import { Type, VarTypeData } from "../typeProcessor/type.ts";
import { isIdentifier, valueToTCString } from "../util/utils.ts";

type JsonObject = Record<string, unknown>;
type Item = { id: string, data: JsonObject };
type Slot = { slot: number, item: Item };

const blockTypes = new Map<string, Block>(
    Object.values(Block).map(block => [getCodeblockIdentifier(block), block]),
);
const eventKeywords = new Map([
    [Block.PLAYER_EVENT, "playerevent"],
    [Block.ENTITY_EVENT, "entityevent"],
    [Block.GAME_EVENT, "gameevent"],
]);
const playerTargets = new Map([
    ["", "player"], ["Default", "default"], ["Selection", "selected"],
    ["Killer", "killer"], ["Damager", "damager"], ["Shooter", "shooter"],
    ["Victim", "victim"], ["AllPlayers", "allPlayers"],
]);
const entityTargets = new Map([
    ["", "entity"], ["Default", "defaultEntity"], ["Selection", "selectedEntity"],
    ["Killer", "killerEntity"], ["Damager", "damagerEntity"], ["Shooter", "shooterEntity"],
    ["Victim", "victimEntity"], ["Projectile", "projectileEntity"], ["AllEntities", "allEntities"],
    ["AllMobs", "allMobs"], ["LastEntity", "lastEntity"],
]);
const scopes = new Map([["unsaved", "global"], ["saved", "saved"], ["local", "local"], ["line", "line"]]);
const parameterTypes = new Map(Object.entries(tcTypeToDFParamType).map(([tc, df]) => [df, tc]));

function object(value: unknown, label: string): JsonObject {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`${label} must be an object`);
    }
    return value as JsonObject;
}

function string(value: unknown, label: string): string {
    if (typeof value !== "string") throw new Error(`${label} must be a string`);
    return value;
}

function numberLiteral(value: unknown, label: string): string {
    if ((typeof value !== "number" && typeof value !== "string")
        || !/^-?\d+(?:\.\d+)?$/.test(String(value))) {
        throw new Error(`unsupported ${label}: ${JSON.stringify(value)}`);
    }
    return String(value);
}

function name(value: unknown): string {
    const text = string(value, "name");
    return isIdentifier(text) && !KEYWORDS.includes(text) ? text : valueToTCString(text);
}

function readItem(raw: unknown): Item {
    const item = object(raw, "item");
    const id = string(item.id, "item id");
    if (!Object.hasOwn(AD.VERSIONS, id) || item.version !== AD.VERSIONS[id]) {
        throw new Error(`unsupported item ${id} version ${JSON.stringify(item.version)}`);
    }
    return { id, data: object(item.data, `${id} data`) };
}

function readSlots(block: JsonObject): Slot[] {
    const { items } = object(block.args, "args");
    if (!Array.isArray(items)) throw new Error("args.items must be an array");
    const seen = new Set<number>();
    return items.map(raw => {
        const { slot, item } = object(raw, "argument");
        if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 0 || slot > 26 || seen.has(slot)) {
            throw new Error(`invalid or duplicate chest slot ${JSON.stringify(slot)}`);
        }
        seen.add(slot);
        return { slot, item: readItem(item) };
    }).sort((a, b) => a.slot - b.slot);
}

function contiguous(slots: Slot[]): Item[] {
    return slots.map(({ slot, item }, index) => {
        if (slot !== index) throw new Error(`sparse chest arguments at slot ${slot}`);
        return item;
    });
}

function value({ id, data }: Item): string {
    switch (id) {
        case "txt": case "comp":
            return (id === "comp" ? "s" : "") + valueToTCString(string(data.name, "text"));
        case "num":
            return numberLiteral(data.name, "number item");
        case "var": {
            const scope = scopes.get(string(data.scope, "variable scope"));
            if (!scope) throw new Error(`unsupported variable scope ${data.scope}`);
            return `${scope} ${name(data.name)}`;
        }
        case "loc": {
            if (data.isBlock !== false) throw new Error("block locations cannot be represented by loc()");
            const loc = object(data.loc, "location");
            return `loc(${["x", "y", "z", "pitch", "yaw"].map(key => numberLiteral(loc[key], key)).join(", ")})`;
        }
        case "item": {
            let snbt = string(data.item, "item SNBT");
            const chunks: string[] = [];
            while (snbt.length > STRING_LENGTH_LIMIT) {
                let end = STRING_LENGTH_LIMIT;
                if (/[\uD800-\uDBFF]/.test(snbt[end - 1])) end--;
                chunks.push(snbt.slice(0, end));
                snbt = snbt.slice(end);
            }
            chunks.push(snbt);
            return `item.fromSNBT(${chunks.map(chunk => "s" + valueToTCString(chunk)).join(", ")})`;
        }
        case "pot": {
            if (data.mappingVersion !== AD.VERSIONS.potion_mapping || typeof data.amp !== "number"
                || !Number.isSafeInteger(data.amp) || data.amp < 0) throw new Error("unsupported potion metadata");
            const potion = string(data.pot, "potion ID");
            if (!AD.getPotionDefinition(potion)) throw new Error(`unknown potion ${potion}`);
            return `pot(${valueToTCString(potion)}, ${data.amp + 1}, ${numberLiteral(data.dur, "potion duration")})`;
        }
        case "snd": {
            const sound = string(data.sound, "sound ID");
            if (data.mappingVersion !== AD.VERSIONS.sound_mapping || !AD.getSoundDefinition(sound)) {
                throw new Error(`unsupported sound ${sound}`);
            }
            const args = [valueToTCString(sound), numberLiteral(data.pitch, "sound pitch"), numberLiteral(data.vol, "sound volume")];
            if (data.variant !== undefined) args.push(valueToTCString(string(data.variant, "sound variant")));
            return `snd(${args.join(", ")})`;
        }
        case "g_val": {
            const type = string(data.type, "game value type");
            const target = string(data.target, "game value target");
            const untargeted = AD.gameValues[type]?.targetType === GameValueTargetType.UNTARGETED;
            const options = untargeted && (target === "" || target === "Default")
                ? ["game", "event"] : [playerTargets.get(target), entityTargets.get(target)];
            const member = AD.getTCGameValueName(type);
            for (const ns of options) {
                const def = ns && Namespace.registry[ns]?.members[member];
                if (isValueDefinition(def) && def.gameValue?.name === type) return `${ns}.${member}`;
            }
            throw new Error(`unsupported game value ${type} on target ${JSON.stringify(target)}`);
        }
        default:
            throw new Error(`unsupported item ${id}`);
    }
}

function argumentsFor(slots: Slot[], action?: AD.Action): string[] {
    const args = contiguous(slots.filter(({ item }) => item.id !== "bl_tag")).map(value);
    for (const { slot, item } of slots.filter(({ item }) => item.id === "bl_tag")) {
        const tag = string(item.data.tag, "tag name");
        const def = action?.tags[tag];
        const option = string(item.data.option, "tag option");
        if (!def || def.chestSlot !== slot || !Object.hasOwn(def.options, option)
            || (item.data.action !== def.action && !action?.aliases.includes(String(item.data.action)))
            || item.data.block !== getCodeblockIdentifier(def.codeblock)) {
            throw new Error(`unsupported tag ${tag} at slot ${slot}`);
        }
        const fallback = valueToTCString(option);
        let expression = fallback;
        if (item.data.variable !== undefined) {
            const variable = readItem(item.data.variable);
            if (variable.id !== "var") throw new Error(`invalid variable for tag ${tag}`);
            expression = `${value(variable)} ?? ${fallback}`;
        }
        args.push(`${AD.getTCTagName(tag)}=${expression}`);
    }
    return args;
}

function annotateVariables(args: string[], items: Item[], definition: FunctionDefinition) {
    const signatures = definition.signatures.filter(({ params }) =>
        items.length >= params.filter(param => !param.optional).length
        && (items.length <= params.length || params.at(-1)?.plural)
    );
    for (const [index, item] of items.entries()) {
        if (item.id !== "var" || !signatures.length) continue;
        const types = signatures.map(({ params }) => {
            const type = (params[index] ?? params.at(-1))?.type;
            return type?.matches(Type.var) ? (type.data as VarTypeData).varType : type;
        });
        const type = types[0];
        // A cast describes what the DiamondFire action already requires. It emits no code block.
        if (type && type !== Type.any && Type.assignableTypes.has(type.name)
            && types.every(candidate => candidate?.toString() === type.toString())) {
            args[index] += ` as ${type}`;
        } else if (definition.action?.name === "SetItemTag" && index === 2
            && types.includes(Type.str) && types.includes(Type.num)) {
            // Both overloads emit the same variable slot. This cast only selects a compiler signature.
            args[index] += " as str";
        }
    }
}

function namespaceCall(type: Block, actionName: string, target: string, slots: Slot[]): string {
    const action = AD.actions.get(type)?.[actionName];
    const member = AD.getTCActionName(type, actionName);
    let candidates: (string | undefined)[] = [];
    if (type === Block.PLAYER_ACTION || type === Block.IF_PLAYER) candidates = [playerTargets.get(target)];
    if (type === Block.ENTITY_ACTION || type === Block.IF_ENTITY) candidates = [entityTargets.get(target)];
    if ((type === Block.GAME_ACTION || type === Block.IF_GAME) && target === "") candidates = ["game", "event"];
    if ((type === Block.SET_VARIABLE || type === Block.IF_VARIABLE) && target === "") {
        candidates = Object.keys(Namespace.registry);
    }
    if (action && !action.hasSubActions) {
        for (const ns of candidates) {
            const def = ns && Namespace.registry[ns]?.members[member];
            if (isFunctionDefinition(def) && def.action === action) {
                const args = argumentsFor(slots, action);
                const positional = slots.filter(({ item }) => item.id !== "bl_tag");
                let assignment = "";
                if (!("compileIf" in def) && def.defaultReturnType !== Type.void) {
                    const out = def.returnVarsAtEnd ? positional.at(-1) : positional[0];
                    if (type !== Block.SET_VARIABLE || def.defaultReturnType.name === "multivalue" || out?.item.id !== "var") {
                        throw new Error(`unsupported return values for action ${actionName}`);
                    }
                    const [output] = args.splice(out.slot, 1);
                    positional.splice(out.slot, 1);
                    assignment = `${output} = `;
                }
                annotateVariables(args, positional.map(({ item }) => item), def);
                return `${assignment}${ns}.${member}(${args.join(", ")})`;
            }
        }
    }
    throw new Error(`unsupported action ${actionName} on target ${JSON.stringify(target)}`);
}

function header(block: JsonObject): string {
    const type = blockTypes.get(string(block.block, "header block type"));
    const slots = readSlots(block);
    if (block.id !== "block" || block.target !== undefined || block.attribute !== undefined) {
        throw new Error("unsupported template header attributes");
    }
    if (type === Block.FUNCTION || type === Block.PROCESS) {
        const action = AD.actions.get(type)?.dynamic;
        const keyword = type === Block.FUNCTION ? "function" : "process";
        const parameters = slots.filter(({ slot, item }) => {
            if (item.id === "hint" && slot === 25 && item.data.id === keyword) return false;
            if (item.id === "bl_tag" && item.data.variable === undefined
                && item.data.option === action?.tags[String(item.data.tag)]?.defaultOption) {
                argumentsFor([{ slot, item }], action);
                return false;
            }
            return true;
        });
        const args = contiguous(parameters).map(({ id, data }) => {
            const tcType = parameterTypes.get(string(data.type, "parameter type"));
            if (id !== "pn_el" || !tcType || typeof data.plural !== "boolean" || typeof data.optional !== "boolean") {
                throw new Error("unsupported parameter metadata");
            }
            const defaultValue = data.default_value === undefined ? "" : ` = ${value(readItem(data.default_value))}`;
            return `${data.plural ? "..." : ""}${name(data.name)}${data.optional ? "?" : ""}: ${tcType}${defaultValue}`;
        });
        return `${keyword} ${name(block.data)}(${args.join(", ")})`;
    }
    const keyword = type && eventKeywords.get(type);
    const action = string(block.action, "event action");
    if (!type || !keyword || slots.length || !Object.hasOwn(AD.actions.get(type) ?? {}, action)) {
        throw new Error(`unsupported event header ${block.block} ${action}`);
    }
    return `${keyword} ${AD.getTCActionName(type, action)}`;
}

function statement(block: JsonObject, functions: ReadonlySet<string>, warnings: Set<string>): { text: string, condition?: boolean } {
    if (block.id !== "block" || block.subAction !== undefined) throw new Error("unsupported block record");
    const type = blockTypes.get(string(block.block, "block type"));
    const target = block.target === undefined ? "" : string(block.target, "target");
    const condition = type === Block.IF_VARIABLE || type === Block.IF_PLAYER
        || type === Block.IF_ENTITY || type === Block.IF_GAME;
    if (block.attribute !== undefined && !(condition && block.attribute === "NOT")) {
        throw new Error(`unsupported block attribute ${JSON.stringify(block.attribute)}`);
    }
    if (!target && type === Block.CALL_FUNCTION) {
        const callee = string(block.data, "function name");
        if (!functions.has(callee)) {
            const quoted = valueToTCString(callee, "'").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
            const warning = `WARNING unknown function ${quoted}`;
            warnings.add(warning);
            return { text: `// ${warning}` };
        }
    }
    const slots = readSlots(block);
    if (!target && (type === Block.CALL_FUNCTION || type === Block.START_PROCESS)) {
        const keyword = type === Block.CALL_FUNCTION ? "call" : "start";
        const args = argumentsFor(slots, AD.actions.get(type)?.dynamic);
        return { text: `${keyword} ${name(block.data)}(${args.join(", ")});` };
    }
    const action = string(block.action, "action");
    if (!target && type === Block.CONTROL) {
        if (action === "Return" && !slots.length) return { text: "return;" };
        if (action === "Wait") {
            const args = argumentsFor(slots, AD.actions.get(type)?.[action]);
            return { text: `wait(${args.join(", ")});` };
        }
    }
    if (!target && action === "=" && (type === Block.SET_VARIABLE || type === Block.IF_VARIABLE) && slots.length === 2) {
        const [left, right] = contiguous(slots);
        if (type === Block.IF_VARIABLE) {
            return { text: `if (${value(left)} ${block.attribute === "NOT" ? "!=" : "=="} ${value(right)})`, condition };
        }
        if (left.id === "var") return { text: `${value(left)} = ${value(right)};` };
    }
    if (!type) throw new Error(`unsupported block type ${block.block}`);
    const call = namespaceCall(type, action, target, slots);
    return condition
        ? { text: `if (${block.attribute === "NOT" ? "!" : ""}${call})`, condition }
        : { text: `${call};` };
}

function renderTemplate(input: unknown, functions: ReadonlySet<string>, warnings: Set<string>): string {
    const { blocks } = object(input, "template");
    if (!Array.isArray(blocks) || !blocks.length) throw new Error("blocks must be a nonempty array");
    const lines: string[] = [];
    let index = 0;
    const bodies: ("if" | "else")[] = [];
    let pendingBody: "if" | "else" | undefined;
    let canFollowWithElse = false;
    const push = (text: string) => lines.push("    ".repeat(bodies.length + 1) + text);
    try {
        lines.push(header(object(blocks[0], "block")) + " {");
        for (index = 1; index < blocks.length; index++) {
            const block = object(blocks[index], "block");
            if (pendingBody) {
                if (block.id !== "bracket" || block.type !== "norm" || block.direct !== "open") {
                    throw new Error("expected an opening condition bracket");
                }
                bodies.push(pendingBody);
                pendingBody = undefined;
                continue;
            }
            if (block.id === "bracket" && block.type === "norm" && block.direct === "close" && bodies.length) {
                canFollowWithElse = bodies.pop() === "if";
                push("}");
                continue;
            }
            if (block.id === "block" && block.block === "else" && canFollowWithElse
                && Object.keys(block).length === 2) {
                lines[lines.length - 1] += " else {";
                pendingBody = "else";
            } else {
                const result = statement(block, functions, warnings);
                push(result.text + (result.condition ? " {" : ""));
                pendingBody = result.condition ? "if" : undefined;
            }
            canFollowWithElse = false;
        }
        if (pendingBody || bodies.length) throw new Error("incomplete condition body");
    } catch (error) {
        const first = blocks[0];
        const label = first?.data ?? first?.action ?? "unknown header";
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${String(label)}, block ${Math.min(index + 1, blocks.length)}: ${message}`);
    }
    return [...lines, "}"].join("\n");
}

/** Collect function declarations across all input files before converting any call. */
export function decompileTemplates(inputs: { file: string, input: unknown }[]): { source: string, warnings: string[] } {
    const templates = inputs.flatMap(({ file, input }) => {
        const list = Array.isArray(input) ? input : [input];
        if (!list.length) throw new Error(`Error in ${file}: expected at least one template`);
        return list.map((template, index) => ({ file, template, index }));
    });
    const functions = new Set<string>();
    for (const { template } of templates) {
        const first = template?.blocks?.[0];
        if (first?.id === "block" && first.block === "func" && typeof first.data === "string") {
            functions.add(first.data);
        }
    }
    const warnings = new Set<string>();
    const sources = templates.map(({ file, template, index }) => {
        try {
            return renderTemplate(template, functions, warnings);
        } catch (error) {
            throw new Error(`Error in ${file}: template ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
        }
    });
    return { source: sources.join("\n\n") + "\n", warnings: [...warnings] };
}
