import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { judge, tally, type Convention, type SourceReader } from "./conventions.js";
import { RulesSchema, type ExtractedRule } from "./schema.js";
import type { Finding, InstructionFile } from "./types.js";

const SYSTEM_PROMPT = `You help mirage, a tool that checks whether the rules in a coding agent's instruction files (CLAUDE.md, AGENTS.md, Cursor rules and so on) still match the code they describe.

You get the instruction files with line numbers, and the file extensions the repo uses. Find the rules about how code is written that can be checked by searching file contents: logging, error handling, imports and exports, naming, which library to use for something, patterns to avoid. Skip rules about process, tone, git, testing workflow, or anything a text search can't settle.

For each checkable rule, return:
- file and line: where the rule is written, exactly as given.
- label: the rule in a few plain words, like "use structlog, not logging".
- extensions: the file extensions the rule applies to, without dots, picked from the list you were given.
- breaks: a JavaScript regular expression that matches a file which goes against the rule. It runs with the m flag on the whole file, so ^ and $ match line starts and ends. Be specific enough not to match comments or unrelated code where you can.
- follows: a regular expression that matches a file which follows the rule, or null if following it just means not breaking it.
- breakWords: a short phrase that finishes the sentence "N files ...", like "import from lodash" or "raise bare Exception".

Return at most 25 rules, and an empty list if nothing is checkable. Never guess at what the code does, you only write the patterns. mirage runs them and counts.`;

export function buildPrompt(files: InstructionFile[], skip: Map<string, Set<number>>, extensions: Map<string, number>): string {
  const parts: string[] = [];
  for (const file of files) {
    const skipped = skip.get(file.short) ?? new Set<number>();
    const numbered = file.lines.map((line, i) => (skipped.has(i + 1) ? null : `${String(i + 1).padStart(4)} | ${line}`)).filter((l): l is string => l !== null);
    parts.push(`<file path="${file.short}">\n${numbered.join("\n")}\n</file>`);
  }
  const exts = [...extensions].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([ext, n]) => `${ext} (${n})`).join(", ");
  return `${parts.join("\n\n")}\n\nExtensions in the repo: ${exts || "none"}`;
}

export function toConvention(rule: ExtractedRule): Convention | string {
  try {
    return {
      label: rule.label,
      extensions: rule.extensions.map((e) => e.replace(/^\./, "")),
      breaks: new RegExp(rule.breaks, "m"),
      follows: rule.follows ? new RegExp(rule.follows, "m") : null,
      breakWords: rule.breakWords,
    };
  } catch {
    return `skipped the rule on ${rule.file}:${rule.line} because its pattern wasn't a valid regular expression.`;
  }
}

export async function extractRules(
  prompt: string,
  clientOptions?: ConstructorParameters<typeof Anthropic>[0],
): Promise<ExtractedRule[]> {
  const client = new Anthropic(clientOptions);
  const response = await client.beta.messages.parse({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(RulesSchema) },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: prompt }],
  });
  if (response.stop_reason === "refusal") throw new Error("claude declined to read these instructions");
  if (!response.parsed_output) throw new Error("claude didn't return rules in the expected shape");
  return response.parsed_output.rules;
}

export async function semanticFindings(
  files: InstructionFile[],
  skip: Map<string, Set<number>>,
  reader: SourceReader,
  extensions: Map<string, number>,
  clientOptions?: ConstructorParameters<typeof Anthropic>[0],
): Promise<{ findings: Finding[]; notes: string[]; checked: number }> {
  const rules = await extractRules(buildPrompt(files, skip, extensions), clientOptions);
  const findings: Finding[] = [];
  const notes: string[] = [];
  const byName = new Map(files.map((f) => [f.short, f]));
  for (const rule of rules) {
    const file = byName.get(rule.file);
    if (!file || rule.line < 1 || rule.line > file.lines.length) continue;
    const convention = toConvention(rule);
    if (typeof convention === "string") {
      notes.push(convention);
      continue;
    }
    const result = judge(file, rule.line, convention, await tally(convention, reader), "claude");
    if (result) findings.push(result);
  }
  return { findings, notes, checked: rules.length };
}

export function isSemanticAvailable(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}
