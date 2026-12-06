import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

export const SKIPPED_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "coverage", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache",
  ".venv", "venv", "env", "__pycache__", ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache", "site-packages", "target", "vendor",
]);
const MAX_FILES = 50_000;

export function toPosix(path: string): string {
  return path.split(sep).join("/");
}

export async function listFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(dir: string): Promise<void> {
    if (files.length >= MAX_FILES) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) await walk(full);
      } else if (entry.isFile()) {
        files.push(toPosix(relative(root, full)));
        if (files.length >= MAX_FILES) return;
      }
    }
  }
  await walk(root);
  return files.sort();
}
