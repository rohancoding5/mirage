import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { addTiebreaker, scan } from "../scan.js";
import { pnpmVitest, withTempDir, writeTree } from "./test-utils.js";

const rulesAt = (findings: { rule: string; line: number | null }[], line: number) => findings.filter((f) => f.line === line).map((f) => f.rule).sort();

test("scan catches the wrong package manager, test runner, formatter and Node version", async () => {
  await withTempDir(async (root) => {
    await writeTree(root, {
      ...pnpmVitest,
      "CLAUDE.md": "# Shop\n\nInstall with `npm install`.\nTests use Jest: `npx jest`\nFormat with Prettier.\nRequires Node 18.\n",
    });
    const { findings } = await scan(root);
    assert.deepEqual(rulesAt(findings, 3), ["contradicted"]);
    assert.match(findings.find((f) => f.line === 3)?.detail ?? "", /uses pnpm/);
    assert.match(findings.find((f) => f.line === 4)?.detail ?? "", /uses vitest/);
    assert.match(findings.find((f) => f.line === 5)?.detail ?? "", /uses biome/);
    assert.deepEqual(rulesAt(findings, 6), ["version-mismatch"]);
  });
});

test("scan leaves lines alone when they match the code or say what not to do", async () => {
  await withTempDir(async (root) => {
    await writeTree(root, {
      ...pnpmVitest,
      "CLAUDE.md": "Use pnpm, not npm.\nRun `pnpm test` and `pnpm run lint`.\nWe moved from jest to vitest.\nDon't use prettier.\nThe client is in `src/api/client.ts`.\nNode 22 or later.\nIf these notes disagree with the code, follow the code.\n",
    });
    const { findings } = await scan(root);
    assert.deepEqual(findings, []);
  });
});

test("scan finds dead paths, missing scripts, make targets and broken imports", async () => {
  await withTempDir(async (root) => {
    await writeTree(root, {
      ...pnpmVitest,
      Makefile: ".PHONY: seed\nseed:\n\tnode seed.js\nclean build:\n\trm -rf dist\n",
      "docs/real.md": "# real\n",
      "CLAUDE.md": "See `src/api/http.ts` and [notes](docs/gone.md).\nFix lint with `pnpm lint:fix`.\nRun `make seed` then `make reset`.\n@docs/real.md\n@docs/missing.md\n",
    });
    const result = await scan(root);
    assert.deepEqual(rulesAt(result.findings, 1), ["dead-path", "dead-path"]);
    assert.deepEqual(rulesAt(result.findings, 2), ["missing-script"]);
    assert.deepEqual(rulesAt(result.findings, 3), ["missing-target"]);
    assert.match(result.findings.find((f) => f.line === 3)?.detail ?? "", /make reset/);
    assert.deepEqual(rulesAt(result.findings, 5), ["dead-import"]);
    assert.ok(result.files.includes("docs/real.md"));
  });
});

test("scan counts files against a style rule the code stopped following", async () => {
  await withTempDir(async (root) => {
    const components: Record<string, string> = {};
    for (const name of ["cart", "checkout", "user", "search"]) components[`src/${name}.tsx`] = `export default function ${name}() { return null; }\n`;
    await writeTree(root, {
      ...pnpmVitest,
      ...components,
      "AGENTS.md": "Use named exports only.\nFollow the code if this file is out of date.\n",
    });
    const { findings } = await scan(root);
    const rule = findings.find((f) => f.line === 1);
    assert.equal(rule?.rule, "contradicted");
    assert.match(rule?.detail ?? "", /4 files use export default and 1 file doesn't/);
  });
});

test("scan reads a Python project's print rule against its logging", async () => {
  await withTempDir(async (root) => {
    const mods: Record<string, string> = {};
    for (const name of ["a", "b", "c"]) mods[`app/${name}.py`] = "import logging\nlog = logging.getLogger(__name__)\nlog.info('hi')\n";
    await writeTree(root, {
      ...mods,
      "pyproject.toml": '[project]\nname = "x"\nrequires-python = ">=3.12"\n[tool.ruff]\n',
      "AGENTS.md": "Use print for debug output.\nFormat with black.\nTarget Python 3.10.\n",
    });
    const { findings } = await scan(root);
    assert.deepEqual(rulesAt(findings, 1), ["contradicted"]);
    assert.match(findings.find((f) => f.line === 2)?.detail ?? "", /uses ruff/);
    assert.deepEqual(rulesAt(findings, 3), ["version-mismatch"]);
  });
});

test("scan warns when CLAUDE.md and AGENTS.md split the rules, and the tiebreaker is added once", async () => {
  await withTempDir(async (root) => {
    await writeTree(root, { ...pnpmVitest, "CLAUDE.md": "# Shop\n", "AGENTS.md": "# Shop\n" });
    const result = await scan(root);
    assert.deepEqual(result.findings.map((f) => f.rule).sort(), ["no-tiebreaker", "split-instructions"]);
    assert.equal(await addTiebreaker(root, result), "CLAUDE.md");
    assert.match(await readFile(join(root, "CLAUDE.md"), "utf8"), /follow the code/);
    const again = await scan(root);
    assert.equal(again.findings.some((f) => f.rule === "no-tiebreaker"), false);
    assert.equal(await addTiebreaker(root, again), null);
  });
});

test("scan is quiet about a repo with no instruction files", async () => {
  await withTempDir(async (root) => {
    await writeTree(root, pnpmVitest);
    const result = await scan(root);
    assert.equal(result.files.length, 0);
    assert.match(result.notes[0], /found no CLAUDE.md/);
  });
});
