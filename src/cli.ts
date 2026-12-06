#!/usr/bin/env node
import { stat } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import { HELP, parseArgs } from "./config.js";
import { renderResult } from "./report.js";
import { addTiebreaker, scan } from "./scan.js";
import { isSemanticAvailable } from "./semantic.js";

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (!options) {
    console.log(HELP);
    return;
  }
  const info = await stat(options.path).catch(() => null);
  if (!info || !info.isDirectory()) throw new Error(`${options.path} isn't a folder`);

  const semantic = options.semantic && isSemanticAvailable();
  const result = await scan(options.path, { semantic });
  if (options.semantic && !semantic) result.notes.push("--semantic was passed but ANTHROPIC_API_KEY isn't set, so only the built-in checks ran.");

  if (options.addTiebreaker) {
    const changed = await addTiebreaker(result.root, result);
    if (changed) {
      result.findings = result.findings.filter((f) => f.rule !== "no-tiebreaker");
      result.notes.push(`added a section to ${changed} telling the agent to follow the code when the two disagree.`);
    } else {
      result.notes.push("didn't add a tiebreaker, one of your files already covers it.");
    }
  }

  const shown = isAbsolute(options.path) ? result.root : relative(process.cwd(), result.root) || ".";
  console.log(options.json ? JSON.stringify(result, null, 2) : renderResult(result, shown.startsWith("..") || isAbsolute(shown) ? shown : shown === "." ? "." : `./${shown}`));
  const failing = options.strict ? result.findings.length > 0 : result.findings.some((f) => f.severity === "high");
  if (failing) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(`mirage: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 2;
});
