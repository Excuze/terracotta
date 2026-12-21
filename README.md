No-compromises usability-focused text->df programming language. \
(Probably also the first df lang that has 100% feature completeness)

See more info at https://owlfroggy.github.io/terracotta-beta-docs/

### Decompile DiamondFire templates

Pass one or more files containing a raw template (`{"blocks":[...]}`), the `hypercube:codetemplatedata` JSON value copied from a template item, or a JSON array containing either. You can paste the item's JSON value with its outer single quotes. The command collects function declarations across all files before writing Terracotta source. If a function definition is missing, it writes one warning per missing function to stderr and inserts `// WARNING unknown function 'name'` at each omitted call site. Supply those templates when migrating code that relies on the calls.

```sh
terracotta decompile join.json testfunc.json > migrated.tc
terracotta compile --file migrated.tc
```

To read and decompile the plot currently open in DiamondFire, launch Minecraft with Terracotta
Client, enter the plot's Dev Mode, then run:

```sh
terracotta decompile-plot > current-plot.tc
```

The command connects to the client mod on `ws://127.0.0.1:39893`, asks you to approve a
session-scoped `EDIT_CODE` permission in Minecraft, rescans the plot, reads each template, and
writes decompiled Terracotta source to stdout. Progress is written to stderr, so redirecting stdout
produces a clean source file. Stay in Dev Mode and do not leave the plot while templates are read.
If DiamondFire refuses to serialize an oversized line, the command continues and prints its
template name and plot-space coordinates. Split that line into smaller templates and rerun the
command to include it.

For this checkout, use `deno task terracotta` in place of `terracotta` after installing the locked npm dependencies.

### Development with Deno

Install Deno 2.9 or newer, then run these commands from this `terracotta/` directory:

```sh
deno install
deno task terracotta version
```

The `terracotta` task runs the TypeScript entry point directly with read-only filesystem access and the one environment variable required by `vscode-jsonrpc`. Pass CLI arguments after the task name, for example:

```sh
deno task terracotta compile --file testscripts/test.tc
deno task terracotta decompile tests/fixtures/diamondfire/join.json
deno task terracotta decompile-plot > current-plot.tc
```

Run the test suite once or keep it running while editing:

```sh
deno task test
deno task test:watch
```

`deno check src/main.ts` runs a separate type-check. It currently reports errors in `src/util/debug.ts`; those are separate from the passing test suite.

Supported constructs include ordinary event and function/process headers, calls, starts, returns, waits, nested conditions with `else`, and actions and conditions available through the compiler's namespaces. Supported values include text, styled text, numbers, variables, game values, sounds, potions, embedded items, and precise `loc()` coordinates. An embedded item becomes `item.fromSNBT(s"...")`, which validates the complete item compound and writes the original SNBT into the compiled template. Unsupported values or blocks and sparse positional slots fail with a template and block number. The command exits before writing source if any input fails.

Beta.10 emits potion durations as strings and omits the editor's function hint. Test round-tripped templates in DiamondFire before using them on a live plot.
