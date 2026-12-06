import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "mirage-test-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

export const pnpmVitest = {
  "package.json": JSON.stringify({
    name: "shop",
    type: "module",
    packageManager: "pnpm@9.12.0",
    scripts: { dev: "vite", build: "vite build", test: "vitest run", lint: "biome check ." },
    devDependencies: { vitest: "^3.0.0", "@biomejs/biome": "^2.0.0" },
  }),
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  ".nvmrc": "22\n",
  "src/api/client.ts": "export const api = 1;\n",
};
