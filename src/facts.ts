import { readFile } from "node:fs/promises";
import { join } from "node:path";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export interface Tool {
  name: string;
  groups: string[];
  mention: RegExp;
}

export const TOOLS: Tool[] = [
  { name: "jest", groups: ["js tests"], mention: /\bjest\b/i },
  { name: "vitest", groups: ["js tests"], mention: /\bvitest\b/i },
  { name: "mocha", groups: ["js tests"], mention: /\bmocha\b/i },
  { name: "pytest", groups: ["python tests"], mention: /\bpytest\b/i },
  { name: "prettier", groups: ["js formatting"], mention: /\bprettier\b/i },
  { name: "biome", groups: ["js formatting", "js linting"], mention: /\bbiome\b/i },
  { name: "eslint", groups: ["js linting"], mention: /\beslint\b/i },
  { name: "oxlint", groups: ["js linting"], mention: /\boxlint\b/i },
  { name: "black", groups: ["python formatting"], mention: /\bblack\b(?!\s+(box|list|hole|screen|background|text))/i },
  { name: "ruff", groups: ["python formatting", "python linting"], mention: /\bruff\b/i },
  { name: "flake8", groups: ["python linting"], mention: /\bflake8\b/i },
];

export interface RepoFacts {
  files: string[];
  fileSet: Set<string>;
  dirs: Set<string>;
  scripts: Set<string>;
  scriptOwners: number;
  deps: Set<string>;
  packageManager: PackageManager | null;
  packageManagerWhy: string;
  moduleType: string | null;
  makeTargets: Set<string> | null;
  justRecipes: Set<string> | null;
  nodeVersion: { major: number; why: string } | null;
  pythonVersion: { version: string; why: string } | null;
  tools: Map<string, string>;
}

const LOCKFILES: [string, PackageManager][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
];

async function read(root: string, file: string): Promise<string | null> {
  return readFile(join(root, file), "utf8").catch(() => null);
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export function parseMakeTargets(text: string): Set<string> {
  const targets = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_.\/%-][A-Za-z0-9_.\/ %-]*?)\s*::?(?!=)/);
    if (!match || line.startsWith("\t")) continue;
    for (const name of match[1].split(/\s+/)) if (name && name !== ".PHONY") targets.add(name);
  }
  return targets;
}

export function parseJustRecipes(text: string): Set<string> {
  const recipes = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^@?([A-Za-z0-9_-]+)(?:\s+[^:=]*)?:(?!=)/);
    if (match) recipes.add(match[1]);
  }
  return recipes;
}

function lowestVersion(spec: string): string | null {
  const match = spec.match(/(\d+)(?:\.(\d+))?/);
  return match ? (match[2] !== undefined ? `${match[1]}.${match[2]}` : match[1]) : null;
}

export async function gatherFacts(root: string, files: string[]): Promise<RepoFacts> {
  const fileSet = new Set(files);
  const dirs = new Set<string>();
  for (const file of files) {
    const parts = file.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }

  const scripts = new Set<string>();
  const deps = new Set<string>();
  let scriptOwners = 0;
  let rootPackage: Record<string, unknown> | null = null;

  for (const file of files.filter((f) => f === "package.json" || f.endsWith("/package.json"))) {
    let pkg: Record<string, unknown>;
    try {
      pkg = record(JSON.parse((await read(root, file)) ?? ""));
    } catch {
      continue;
    }
    if (file === "package.json") rootPackage = pkg;
    scriptOwners++;
    for (const name of Object.keys(record(pkg.scripts))) scripts.add(name);
    for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const name of Object.keys(record(pkg[section]))) deps.add(name);
    }
    if (pkg.jest) deps.add("jest");
    if (pkg.prettier) deps.add("prettier");
    if (pkg.eslintConfig) deps.add("eslint");
  }

  let packageManager: PackageManager | null = null;
  let packageManagerWhy = "";
  const declared = typeof rootPackage?.packageManager === "string" ? rootPackage.packageManager.match(/^(npm|pnpm|yarn|bun)@/) : null;
  if (declared) {
    packageManager = declared[1] as PackageManager;
    packageManagerWhy = `package.json says "packageManager": "${rootPackage?.packageManager}"`;
  } else {
    const locks = LOCKFILES.filter(([file]) => fileSet.has(file));
    const kinds = new Set(locks.map(([, kind]) => kind));
    if (kinds.size === 1) {
      packageManager = locks[0][1];
      packageManagerWhy = `the repo has ${locks[0][0]}`;
    }
  }

  const makefile = ["Makefile", "makefile", "GNUmakefile"].find((f) => fileSet.has(f));
  const justfile = ["justfile", "Justfile", ".justfile"].find((f) => fileSet.has(f));

  let nodeVersion: RepoFacts["nodeVersion"] = null;
  for (const file of [".nvmrc", ".node-version"]) {
    const text = fileSet.has(file) ? await read(root, file) : null;
    const version = text ? lowestVersion(text) : null;
    if (version) {
      nodeVersion = { major: Number(version.split(".")[0]), why: `${file} says ${text?.trim()}` };
      break;
    }
  }
  const engines = record(rootPackage?.engines).node;
  if (!nodeVersion && typeof engines === "string" && lowestVersion(engines)) {
    nodeVersion = { major: Number(lowestVersion(engines)?.split(".")[0]), why: `package.json engines say node ${engines}` };
  }

  const pyproject = fileSet.has("pyproject.toml") ? await read(root, "pyproject.toml") : null;
  let pythonVersion: RepoFacts["pythonVersion"] = null;
  const pinned = fileSet.has(".python-version") ? await read(root, ".python-version") : null;
  if (pinned && lowestVersion(pinned)) pythonVersion = { version: lowestVersion(pinned) as string, why: `.python-version says ${pinned.trim()}` };
  const requires = pyproject?.match(/requires-python\s*=\s*["']([^"']+)["']/);
  if (!pythonVersion && requires && lowestVersion(requires[1])) {
    pythonVersion = { version: lowestVersion(requires[1]) as string, why: `pyproject.toml requires-python is "${requires[1]}"` };
  }

  const pythonText = [pyproject ?? ""];
  for (const file of files.filter((f) => /(^|\/)(requirements[^/]*\.(txt|in)|setup\.cfg|tox\.ini)$/.test(f))) pythonText.push((await read(root, file)) ?? "");
  const python = pythonText.join("\n");
  const has = (pattern: RegExp) => files.some((f) => pattern.test(f));

  const tools = new Map<string, string>();
  const evidence: [string, () => string | null][] = [
    ["jest", () => (deps.has("jest") ? "jest is in package.json" : has(/(^|\/)jest\.config\.\w+$/) ? "there is a jest.config file" : null)],
    ["vitest", () => (deps.has("vitest") ? "vitest is in package.json" : has(/(^|\/)vitest\.(config|workspace)\.\w+$/) ? "there is a vitest config" : null)],
    ["mocha", () => (deps.has("mocha") ? "mocha is in package.json" : has(/(^|\/)\.mocharc/) ? "there is a .mocharc" : null)],
    ["pytest", () => (/\bpytest\b/.test(python) ? "pytest is in the Python config" : has(/(^|\/)(conftest\.py|pytest\.ini)$/) ? "there is a conftest.py or pytest.ini" : null)],
    ["prettier", () => (deps.has("prettier") ? "prettier is in package.json" : has(/(^|\/)(\.prettierrc[^/]*|prettier\.config\.\w+)$/) ? "there is a prettier config" : null)],
    ["biome", () => (deps.has("@biomejs/biome") ? "@biomejs/biome is in package.json" : has(/(^|\/)biome\.jsonc?$/) ? "there is a biome.json" : null)],
    ["eslint", () => (deps.has("eslint") ? "eslint is in package.json" : has(/(^|\/)(eslint\.config\.\w+|\.eslintrc[^/]*)$/) ? "there is an eslint config" : null)],
    ["oxlint", () => (deps.has("oxlint") ? "oxlint is in package.json" : has(/(^|\/)\.?oxlintrc\.json$/) ? "there is an oxlint config" : null)],
    ["black", () => (/\[tool\.black\]|^\s*["']?black\b/m.test(python) ? "black is in the Python config" : null)],
    ["ruff", () => (/\[tool\.ruff|^\s*["']?ruff\b/m.test(python) ? "ruff is in the Python config" : has(/(^|\/)\.?ruff\.toml$/) ? "there is a ruff.toml" : null)],
    ["flake8", () => (/\[flake8\]|^\s*["']?flake8\b/m.test(python) ? "flake8 is in the Python config" : has(/(^|\/)\.flake8$/) ? "there is a .flake8" : null)],
  ];
  for (const [name, find] of evidence) {
    const why = find();
    if (why) tools.set(name, why);
  }

  return {
    files,
    fileSet,
    dirs,
    scripts,
    scriptOwners,
    deps,
    packageManager,
    packageManagerWhy,
    moduleType: typeof rootPackage?.type === "string" ? rootPackage.type : rootPackage ? "commonjs" : null,
    makeTargets: makefile ? parseMakeTargets((await read(root, makefile)) ?? "") : null,
    justRecipes: justfile ? parseJustRecipes((await read(root, justfile)) ?? "") : null,
    nodeVersion,
    pythonVersion,
    tools,
  };
}
