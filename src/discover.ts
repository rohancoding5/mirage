import { readFile, stat } from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { toPosix } from "./files.js";
import type { Finding, InstructionFile } from "./types.js";

const BY_NAME = new Set(["AGENTS.md", "CLAUDE.md", "CLAUDE.local.md", "GEMINI.md", ".cursorrules", ".windsurfrules"]);
const FIXED = new Set([".claude/CLAUDE.md", ".github/copilot-instructions.md"]);
const IN_FOLDER: [string, RegExp][] = [
  [".cursor/rules/", /\.mdc?$/],
  [".github/instructions/", /\.instructions\.md$/],
  [".windsurf/rules/", /\.md$/],
  [".clinerules/", /\.md$/],
];
const MAX_IMPORT_DEPTH = 5;

export function isInstructionFile(file: string): boolean {
  const base = file.split("/").pop() ?? file;
  if (FIXED.has(file)) return true;
  if (BY_NAME.has(base) && (base === "AGENTS.md" || base === "CLAUDE.md" || base === "CLAUDE.local.md" || !file.includes("/"))) return true;
  return IN_FOLDER.some(([folder, pattern]) => file.startsWith(folder) && pattern.test(file));
}

export function fenceMap(lines: string[]): boolean[] {
  let open = false;
  return lines.map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      open = !open;
      return true;
    }
    return open;
  });
}

export function importsIn(lines: string[], fenced: boolean[]): { target: string; line: number }[] {
  const found: { target: string; line: number }[] = [];
  lines.forEach((line, index) => {
    if (fenced[index]) return;
    const outsideCode = line.replace(/`[^`]*`/g, " ");
    for (const match of outsideCode.matchAll(/(?:^|\s)@((?:~\/|\.{1,2}\/|\/)?[\w.-]+(?:\/[\w.-]+)*)/g)) {
      const target = match[1];
      if (/^[\w-]+$/.test(target) || target.includes("@")) continue;
      found.push({ target, line: index + 1 });
    }
  });
  return found;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then((info) => info.isFile()).catch(() => false);
}

export async function loadInstructions(root: string, files: string[]): Promise<{ instructions: InstructionFile[]; findings: Finding[] }> {
  const instructions: InstructionFile[] = [];
  const findings: Finding[] = [];
  const seen = new Set<string>();

  async function load(short: string, importedFrom: string | null, depth: number): Promise<void> {
    if (seen.has(short)) return;
    seen.add(short);
    const text = await readFile(join(root, short), "utf8").catch(() => null);
    if (text === null) return;
    const lines = text.split(/\r?\n/);
    const fenced = fenceMap(lines);
    instructions.push({ path: join(root, short), short, lines, fenced, importedFrom });

    const base = short.split("/").pop() ?? "";
    if (!/^CLAUDE(\.local)?\.md$/.test(base) && importedFrom === null) return;
    if (depth >= MAX_IMPORT_DEPTH) return;

    for (const { target, line } of importsIn(lines, fenced)) {
      if (target.startsWith("~/")) continue;
      const full = target.startsWith("/") ? join(root, target) : resolve(dirname(join(root, short)), target);
      const relativeTarget = toPosix(posix.normalize(toPosix(full).slice(toPosix(root).length + 1)));
      if (!(await exists(full))) {
        findings.push({
          file: short,
          line,
          severity: "medium",
          rule: "dead-import",
          quote: lines[line - 1].trim(),
          detail: `@${target} pulls another file into the agent's instructions, but there is no file there. The agent silently gets less than you think.`,
        });
        continue;
      }
      if (!full.startsWith(root)) continue;
      await load(relativeTarget, short, depth + 1);
    }
  }

  for (const file of files.filter(isInstructionFile)) await load(file, null, 0);
  return { instructions, findings };
}
