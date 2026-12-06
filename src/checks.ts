import { posix } from "node:path";
import { TOOLS, type PackageManager, type RepoFacts } from "./facts.js";
import { SKIPPED_DIRS } from "./files.js";
import type { Finding, InstructionFile } from "./types.js";

const KNOWN_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|md|mdx|json|jsonc|ya?ml|toml|go|rs|java|kt|rb|php|swift|sh|css|scss|html|sql|txt|lock|ini|cfg|env\.example|prisma|graphql|proto|vue|svelte)$/i;
const PNPM_BUILTINS = new Set(["add", "install", "i", "update", "up", "remove", "rm", "link", "unlink", "import", "rebuild", "prune", "fetch", "patch", "exec", "dlx", "create", "init", "publish", "pack", "outdated", "list", "ls", "why", "audit", "store", "env", "setup", "licenses", "deploy", "doctor", "config", "run", "recursive", "-r", "--filter", "-F", "-C", "--dir", "approve-builds", "self-update"]);
const YARN_BUILTINS = new Set(["add", "install", "remove", "upgrade", "up", "why", "dlx", "init", "create", "config", "cache", "global", "info", "link", "unlink", "pack", "publish", "run", "exec", "workspace", "workspaces", "set", "plugin", "version", "npm", "explain", "constraints", "node", "bin", "-D", "--cwd"]);
const BUN_BUILTINS = new Set(["install", "i", "add", "remove", "update", "x", "create", "init", "build", "test", "pm", "link", "upgrade", "run", "outdated", "publish", "patch"]);
const COMMON_BINS = new Set(["tsc", "tsx", "ts-node", "vitest", "jest", "eslint", "prettier", "biome", "turbo", "nx", "next", "vite", "playwright", "changeset", "node", "esbuild", "rollup", "webpack", "astro", "nuxt", "svelte-kit", "prisma", "drizzle-kit", "wrangler", "vercel", "storybook", "lerna", "knip", "oxlint", "tailwindcss"]);
const NEGATION = /(\bnot|\bnever|\bdon'?t|\bdo not|\binstead of|\brather than|\bno longer|\bavoid|\bfrom|\breplac\w*|\bmigrat\w*|\bover|\bunlike|\bno|\bwithout|\bnor)\s+(?:[`"'(]?[\w./@-]+[`"')]?,?\s+){0,2}[`"'(]?$/i;

export function negated(line: string, index: number): boolean {
  return NEGATION.test(line.slice(Math.max(0, index - 40), index));
}

function finding(file: InstructionFile, line: number, severity: Finding["severity"], rule: string, detail: string): Finding {
  return { file: file.short, line, severity, rule, quote: file.lines[line - 1].trim(), detail };
}

function backticks(line: string): string[] {
  return [...line.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim());
}

function commandSources(file: InstructionFile): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  file.lines.forEach((raw, index) => {
    if (file.fenced[index]) {
      if (/^\s*(```|~~~)/.test(raw)) return;
      out.push({ line: index + 1, text: raw.replace(/^\s*[$>]\s+/, "") });
    } else {
      for (const span of backticks(raw)) out.push({ line: index + 1, text: span });
    }
  });
  return out;
}

function splitCommands(text: string): string[][] {
  return text
    .split(/&&|\|\||;|\|/)
    .map((part) => part.trim().split(/\s+/).filter(Boolean))
    .map((words) => {
      let i = 0;
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
      return words.slice(i);
    })
    .filter((words) => words.length > 0);
}

function scriptsList(facts: RepoFacts): string {
  const names = [...facts.scripts].sort();
  if (names.length === 0) return "There are no scripts at all.";
  const shown = names.slice(0, 8).join(", ");
  return `Scripts that exist: ${shown}${names.length > 8 ? ` and ${names.length - 8} more` : ""}.`;
}

export function scriptFor(words: string[]): { manager: PackageManager; script: string } | null {
  const [tool, sub, third] = words;
  if (tool === "npm") {
    if ((sub === "run" || sub === "run-script") && third && !third.startsWith("-")) return { manager: "npm", script: third };
    if (sub === "test" || sub === "t") return { manager: "npm", script: "test" };
    return null;
  }
  if (tool === "pnpm" || tool === "yarn" || tool === "bun") {
    if (sub === "run" && third && !third.startsWith("-")) return { manager: tool, script: third };
    const builtins = tool === "pnpm" ? PNPM_BUILTINS : tool === "yarn" ? YARN_BUILTINS : BUN_BUILTINS;
    if (sub && !sub.startsWith("-") && !builtins.has(sub) && !sub.includes("/") && !sub.includes(".")) return { manager: tool, script: sub };
    if (tool === "pnpm" && sub === "test") return { manager: tool, script: "test" };
  }
  return null;
}

export function checkCommands(file: InstructionFile, facts: RepoFacts): Finding[] {
  const findings: Finding[] = [];
  const reported = new Set<string>();
  for (const { line, text } of commandSources(file)) {
    for (const words of splitCommands(text)) {
      const key = `${line}:${words.slice(0, 3).join(" ")}`;
      if (reported.has(key)) continue;
      const script = scriptFor(words);
      const binary = script !== null && script.manager !== "npm" && !words.includes("run") && (facts.deps.has(script.script) || COMMON_BINS.has(script.script));
      if (script && !binary && facts.scriptOwners > 0 && !facts.scripts.has(script.script)) {
        reported.add(key);
        findings.push(finding(file, line, "medium", "missing-script", `\`${words.slice(0, 3).join(" ")}\` runs a script called ${script.script}, but no package.json in the repo defines it. ${scriptsList(facts)}`));
      }
      if (words[0] === "make" && words[1] && !words[1].startsWith("-") && !words[1].includes("=")) {
        reported.add(key);
        if (facts.makeTargets === null) {
          findings.push(finding(file, line, "medium", "missing-target", `\`make ${words[1]}\` needs a Makefile, and the repo doesn't have one.`));
        } else if (!facts.makeTargets.has(words[1])) {
          findings.push(finding(file, line, "medium", "missing-target", `\`make ${words[1]}\` isn't a target in the Makefile. It has ${[...facts.makeTargets].slice(0, 8).join(", ") || "no targets"}.`));
        }
      }
      if (words[0] === "just" && words[1] && !words[1].startsWith("-")) {
        reported.add(key);
        if (facts.justRecipes === null) {
          findings.push(finding(file, line, "medium", "missing-target", `\`just ${words[1]}\` needs a justfile, and the repo doesn't have one.`));
        } else if (!facts.justRecipes.has(words[1])) {
          findings.push(finding(file, line, "medium", "missing-target", `\`just ${words[1]}\` isn't a recipe in the justfile. It has ${[...facts.justRecipes].slice(0, 8).join(", ") || "no recipes"}.`));
        }
      }
    }
  }
  return findings;
}

const EXAMPLE = /(\blike|e\.g\.?|\bfor example|\bsuch as|\bexample|\bcalled|\bnamed|\bcreate|\badd|\bnew|\bgenerates?|\bwrites?)[\s:,]*(?:[`"'(]?[\w./@-]+[`"')]?,?\s+){0,1}[`"'(]?$/i;

function pathCandidates(file: InstructionFile): { line: number; path: string }[] {
  const out: { line: number; path: string }[] = [];
  file.lines.forEach((raw, index) => {
    if (file.fenced[index]) return;
    for (const match of raw.matchAll(/`([^`\n]+)`/g)) {
      const span = match[1].trim();
      const at = match.index ?? 0;
      if (/\s/.test(span) || negated(raw, at) || EXAMPLE.test(raw.slice(Math.max(0, at - 30), at))) continue;
      out.push({ line: index + 1, path: span });
    }
    for (const link of raw.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) out.push({ line: index + 1, path: link[1] });
  });
  return out;
}

export function checkPaths(file: InstructionFile, facts: RepoFacts): Finding[] {
  const findings: Finding[] = [];
  const base = file.short.includes("/") ? file.short.slice(0, file.short.lastIndexOf("/")) : "";
  const seen = new Set<string>();

  for (const { line, path } of pathCandidates(file)) {
    if (/^[a-z]+:\/\//i.test(path) || /^(mailto|data):/i.test(path) || /[*<>{}$|?!]/.test(path) || path.startsWith("~")) continue;
    if (/^@[\w-]+\/[\w.-]+$/.test(path) && !KNOWN_EXT.test(path)) continue;
    const clean = path.replace(/:\d+(:\d+)?$/, "").replace(/\/$/, "");
    if (SKIPPED_DIRS.has(clean.replace(/^\.?\//, "").split("/")[0])) continue;
    const hasExt = KNOWN_EXT.test(clean);
    const hasSlash = clean.includes("/");
    if (!hasSlash) continue;
    if (clean.startsWith("/") && !hasExt) continue;
    if (!/^[\w@./-]+$/.test(clean) || /^\.+$/.test(clean)) continue;
    if (!hasExt) {
      const first = clean.replace(/^\.\//, "").split("/")[0];
      if (!facts.dirs.has(first) && !(base && facts.dirs.has(posix.join(base, first)))) continue;
    }

    const candidates = new Set<string>();
    const trimmed = clean.replace(/^\//, "");
    candidates.add(posix.normalize(trimmed));
    if (base) candidates.add(posix.normalize(posix.join(base, clean)));
    const found = [...candidates].some((c) => facts.fileSet.has(c) || facts.dirs.has(c));
    if (found) continue;
    if (facts.files.some((f) => f.endsWith("/" + trimmed)) || [...facts.dirs].some((d) => d.endsWith("/" + trimmed))) continue;

    const key = `${line}:${clean}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push(finding(file, line, "medium", "dead-path", `${clean} doesn't exist in the repo anymore. An agent that trusts this line will go looking for it, or worse, create it.`));
  }
  return findings;
}

const PM_USE = /\b(npm|pnpm|yarn|bun)\s+(run|install|i|ci|add|test|t|exec|dlx|x|build|dev|start|lint|remove|rm)\b|\buse\s+(npm|pnpm|yarn|bun)\b/gi;

export function checkPackageManager(file: InstructionFile, facts: RepoFacts): Finding[] {
  const actual = facts.packageManager;
  if (!actual) return [];
  const hits: number[] = [];
  let claimed: string | null = null;
  file.lines.forEach((line, index) => {
    if (new RegExp(`\\b${actual}\\b`, "i").test(line)) return;
    for (const match of line.matchAll(PM_USE)) {
      const manager = (match[1] ?? match[3]).toLowerCase();
      if (manager === actual) continue;
      if (/\s-g\b|--global/.test(line.slice(match.index ?? 0))) continue;
      if (negated(line, match.index ?? 0)) continue;
      if (manager === "npm" && /\bnpm\s+(publish|login|version|pack)\b/.test(line)) continue;
      hits.push(index + 1);
      claimed ??= manager;
      break;
    }
  });
  if (hits.length === 0) return [];
  const others = hits.slice(1);
  const also = others.length ? ` It does the same on line${others.length === 1 ? "" : "s"} ${others.slice(0, 6).join(", ")}${others.length > 6 ? " and more" : ""}.` : "";
  return [finding(file, hits[0], "high", "contradicted", `this tells the agent to use ${claimed}, but ${facts.packageManagerWhy}, so the project uses ${actual}.${also} Mixing them leaves a second lockfile behind and can install different versions.`)];
}

export function checkTools(file: InstructionFile, facts: RepoFacts): Finding[] {
  const findings: Finding[] = [];
  file.lines.forEach((line, index) => {
    for (const tool of TOOLS) {
      const pattern = new RegExp(`(?<![\\w./@-])${tool.mention.source.replace(/\\b/g, "")}(?![\\w/@-])`, "i");
      const match = line.match(pattern);
      if (!match || match.index === undefined) continue;
      if (facts.tools.has(tool.name) || negated(line, match.index)) continue;
      const rivals = TOOLS.filter((other) => other.name !== tool.name && other.groups.some((g) => tool.groups.includes(g)) && facts.tools.has(other.name));
      const rivalMentioned = rivals.some((rival) => new RegExp(`\\b${rival.name}\\b`, "i").test(line));
      if (rivals.length && !rivalMentioned) {
        const rival = rivals[0];
        findings.push(finding(file, index + 1, "high", "contradicted", `this points the agent at ${tool.name}, but the repo uses ${rival.name} (${facts.tools.get(rival.name)}), and nothing sets up ${tool.name}.`));
      } else if (!rivals.length && (file.fenced[index] || backticks(line).some((span) => pattern.test(span)))) {
        findings.push(finding(file, index + 1, "medium", "not-set-up", `this runs ${tool.name}, but nothing in the repo installs or configures it.`));
      }
    }
  });
  return findings;
}

export function checkVersions(file: InstructionFile, facts: RepoFacts): Finding[] {
  const findings: Finding[] = [];
  file.lines.forEach((line, index) => {
    if (facts.nodeVersion) {
      const majors = [...line.matchAll(/\bnode(?:\.?js)?\s*(?:v|version\s*)?(?:>=?\s*)?(\d{1,2})(?:\.\d+)*(?!\d|\.\d)/gi)].map((m) => Number(m[1]));
      if (majors.length && !majors.includes(facts.nodeVersion.major) && majors.every((m) => m >= 4)) {
        findings.push(finding(file, index + 1, "medium", "version-mismatch", `this says Node ${majors.join(" or ")}, but ${facts.nodeVersion.why}.`));
      }
    }
    if (facts.pythonVersion && facts.pythonVersion.version.includes(".")) {
      const versions = [...line.matchAll(/\bpython\s*(?:>=?\s*)?(3\.\d{1,2})(?!\d|\.\d)/gi)].map((m) => m[1]);
      if (versions.length && !versions.includes(facts.pythonVersion.version)) {
        findings.push(finding(file, index + 1, "medium", "version-mismatch", `this says Python ${versions.join(" or ")}, but ${facts.pythonVersion.why}.`));
      }
    }
  });
  return findings;
}

export function checkModuleType(file: InstructionFile, facts: RepoFacts): Finding[] {
  if (facts.moduleType !== "module") return [];
  const findings: Finding[] = [];
  file.lines.forEach((line, index) => {
    const match = line.match(/\bCommonJS\b|`require\(|\brequire\(\)/i);
    if (!match || match.index === undefined || negated(line, match.index)) return;
    findings.push(finding(file, index + 1, "high", "contradicted", `this steers the agent toward CommonJS, but package.json has "type": "module", so require() won't work in .js files.`));
  });
  return findings;
}
