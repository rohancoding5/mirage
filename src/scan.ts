import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { checkCommands, checkModuleType, checkPackageManager, checkPaths, checkTools, checkVersions } from "./checks.js";
import { checkConventions, SourceReader } from "./conventions.js";
import { loadInstructions } from "./discover.js";
import { gatherFacts } from "./facts.js";
import { listFiles } from "./files.js";
import { semanticFindings } from "./semantic.js";
import type { Finding, InstructionFile, Result, Severity } from "./types.js";

export interface ScanOptions {
  semantic?: boolean;
  clientOptions?: ConstructorParameters<typeof Anthropic>[0];
}

const ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
const TIEBREAKER = /(disagree|conflict|out of date|outdated|stale|don'?t match|doesn'?t match).{0,120}\b(follow|trust|prefer|believe|go with)\b.{0,30}\bcode\b|\bcode\b.{0,40}\b(wins|is the source of truth|takes priority|overrides)/i;

export const TIEBREAKER_TEXT = `
## When this file and the code disagree

These notes can fall behind the code. If something here doesn't match what the code does, follow the code and tell me which line is out of date.
`;

export function crossFileFindings(instructions: InstructionFile[]): Finding[] {
  const findings: Finding[] = [];
  const top = instructions.filter((f) => f.importedFrom === null);
  const agents = top.find((f) => f.short === "AGENTS.md");
  const claude = top.find((f) => f.short === "CLAUDE.md" || f.short === ".claude/CLAUDE.md");
  const claudeReadsAgents = instructions.some((f) => f.short === "AGENTS.md" && f.importedFrom !== null);
  if (agents && claude && !claudeReadsAgents && !claude.lines.some((l) => /AGENTS\.md/.test(l))) {
    findings.push({
      file: claude.short,
      line: null,
      severity: "medium",
      rule: "split-instructions",
      quote: "",
      detail: "the repo has both CLAUDE.md and AGENTS.md, and CLAUDE.md never brings AGENTS.md in. Claude Code reads CLAUDE.md, other agents read AGENTS.md, so each one follows a different set of rules. Add a line with @AGENTS.md to CLAUDE.md, or merge the two.",
    });
  }
  if (instructions.length && !instructions.some((f) => f.lines.some((l) => TIEBREAKER.test(l)))) {
    findings.push({
      file: (claude ?? agents ?? instructions[0]).short,
      line: null,
      severity: "low",
      rule: "no-tiebreaker",
      quote: "",
      detail: "nothing tells the agent what to do when these notes and the code disagree, and agents side with the notes most of the time. mirage --add-tiebreaker adds a short section that tells it to follow the code and point out the stale line.",
    });
  }
  return findings;
}

function sortFindings(findings: Finding[]): Finding[] {
  return findings.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0) || ORDER[a.severity] - ORDER[b.severity]);
}

function dedupe(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = `${f.file}:${f.line}:${f.rule}:${f.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function scan(target: string, options: ScanOptions = {}): Promise<Result> {
  const root = resolve(target);
  const files = await listFiles(root);
  const facts = await gatherFacts(root, files);
  const { instructions, findings: importFindings } = await loadInstructions(root, files);
  const notes: string[] = [];
  const findings: Finding[] = [...importFindings];

  if (instructions.length === 0) {
    notes.push("found no CLAUDE.md, AGENTS.md, GEMINI.md, Copilot instructions or Cursor rules here.");
    return { root, files: [], findings: [], notes };
  }

  const reader = new SourceReader(root, files);
  const checkedLines = new Map<string, Set<number>>();

  for (const file of instructions) {
    findings.push(
      ...checkPaths(file, facts),
      ...checkCommands(file, facts),
      ...checkPackageManager(file, facts),
      ...checkTools(file, facts),
      ...checkVersions(file, facts),
      ...checkModuleType(file, facts),
    );
    const conventions = await checkConventions(file, reader);
    findings.push(...conventions.findings);
    checkedLines.set(file.short, conventions.checkedLines);
  }
  findings.push(...crossFileFindings(instructions));

  if (options.semantic) {
    const extensions = new Map<string, number>();
    for (const file of files) {
      const ext = file.includes(".") ? file.split(".").pop()?.toLowerCase() : undefined;
      if (ext && ext.length <= 5) extensions.set(ext, (extensions.get(ext) ?? 0) + 1);
    }
    try {
      const semantic = await semanticFindings(instructions, checkedLines, reader, extensions, options.clientOptions);
      findings.push(...semantic.findings);
      notes.push(...semantic.notes);
      notes.push(`Claude turned ${semantic.checked} rule${semantic.checked === 1 ? "" : "s"} into patterns, and mirage counted them against the code.`);
    } catch (err) {
      notes.push(`Claude's pass failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { root, files: instructions.map((f) => f.short), findings: sortFindings(dedupe(findings)), notes };
}

export async function addTiebreaker(root: string, result: Result): Promise<string | null> {
  if (!result.findings.some((f) => f.rule === "no-tiebreaker")) return null;
  const target = ["CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md"].find((f) => result.files.includes(f)) ?? result.files[0];
  if (!target) return null;
  await appendFile(resolve(root, target), TIEBREAKER_TEXT);
  return target;
}
