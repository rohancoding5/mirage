import { test } from "node:test";
import assert from "node:assert/strict";
import { negated, scriptFor } from "../checks.js";
import { fenceMap, importsIn, isInstructionFile } from "../discover.js";
import { parseJustRecipes, parseMakeTargets } from "../facts.js";

test("negated spots the words that turn a mention into a warning", () => {
  const check = (line: string, word: string) => negated(line, line.indexOf(word));
  assert.equal(check("use vitest, not jest", "jest"), true);
  assert.equal(check("we moved away from jest last year", "jest"), true);
  assert.equal(check("prefer biome over prettier", "prettier"), true);
  assert.equal(check("tests run with jest", "jest"), false);
});

test("scriptFor knows which pnpm, yarn and bun words are their own commands", () => {
  assert.deepEqual(scriptFor(["pnpm", "lint:fix"]), { manager: "pnpm", script: "lint:fix" });
  assert.deepEqual(scriptFor(["npm", "run", "build"]), { manager: "npm", script: "build" });
  assert.deepEqual(scriptFor(["npm", "test"]), { manager: "npm", script: "test" });
  assert.equal(scriptFor(["pnpm", "add", "zod"]), null);
  assert.equal(scriptFor(["yarn", "dlx", "x"]), null);
  assert.equal(scriptFor(["bun", "test"]), null);
  assert.equal(scriptFor(["npm", "install"]), null);
});

test("isInstructionFile finds the files each agent reads", () => {
  for (const file of ["AGENTS.md", "packages/api/AGENTS.md", "CLAUDE.md", ".claude/CLAUDE.md", ".cursorrules", ".cursor/rules/style.mdc", ".github/copilot-instructions.md", ".github/instructions/api.instructions.md", "GEMINI.md"]) {
    assert.equal(isInstructionFile(file), true, file);
  }
  for (const file of ["README.md", "docs/GEMINI.md", ".cursor/settings.json"]) assert.equal(isInstructionFile(file), false, file);
});

test("importsIn skips code, emails and bare handles", () => {
  const lines = ["@AGENTS.md and @docs/style.md", "mail me@example.com or ping @sam", "```", "@inside/fence.md", "```", "`@in/code.md`"];
  assert.deepEqual(importsIn(lines, fenceMap(lines)).map((i) => i.target), ["AGENTS.md", "docs/style.md"]);
});

test("parseMakeTargets and parseJustRecipes read targets and recipes", () => {
  assert.deepEqual([...parseMakeTargets(".PHONY: a\na b:\n\techo\nVAR := 1\nc::\n")].sort(), ["a", "b", "c"]);
  assert.deepEqual([...parseJustRecipes("test *args:\n  pytest\n@lint:\n  ruff check\nx := '1'\n")].sort(), ["lint", "test"]);
});
