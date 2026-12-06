# mirage

Checks your CLAUDE.md, AGENTS.md and other agent instruction files against the code, and shows you every line the code no longer agrees with.

Say a project moved to pnpm, Vitest and Biome a few months ago, but its CLAUDE.md still says this:

```markdown
# Shop

Install with `npm install`, then run `npm run dev`.

- Tests use Jest: `npx jest --watch`
- Format with Prettier before committing.
- Fix lint with `pnpm lint:fix`.
- The API client lives in `src/api/http.ts`, routes are in `src/routes/`.
- Requires Node 18.
- Use named exports only, never default exports.
- See [the architecture notes](docs/architecture.md).
- Run `make seed` to load sample data.

@docs/conventions.md
```

```bash
mirage ./my-app
```

```
mirage read 2 instruction files in ./my-app

CLAUDE.md
  [MEDIUM] whole file / split-instructions
    the repo has both CLAUDE.md and AGENTS.md, and CLAUDE.md never brings AGENTS.md in. Claude Code reads CLAUDE.md, other agents read AGENTS.md, so each one follows a different set of rules. Add a line with @AGENTS.md to CLAUDE.md, or merge the two.
  [LOW] whole file / no-tiebreaker
    nothing tells the agent what to do when these notes and the code disagree, and agents side with the notes most of the time. mirage --add-tiebreaker adds a short section that tells it to follow the code and point out the stale line.
  [HIGH] line 3 / contradicted
    "Install with `npm install`, then run `npm run dev`."
    this tells the agent to use npm, but package.json says "packageManager": "pnpm@9.12.0", so the project uses pnpm. Mixing them leaves a second lockfile behind and can install different versions.
  [HIGH] line 5 / contradicted
    "- Tests use Jest: `npx jest --watch`"
    this points the agent at jest, but the repo uses vitest (vitest is in package.json), and nothing sets up jest.
  [HIGH] line 6 / contradicted
    "- Format with Prettier before committing."
    this points the agent at prettier, but the repo uses biome (@biomejs/biome is in package.json), and nothing sets up prettier.
  [MEDIUM] line 7 / missing-script
    "- Fix lint with `pnpm lint:fix`."
    `pnpm lint:fix` runs a script called lint:fix, but no package.json in the repo defines it. Scripts that exist: build, dev, lint, test.
  [MEDIUM] line 8 / dead-path
    "- The API client lives in `src/api/http.ts`, routes are in `src/routes/`."
    src/api/http.ts doesn't exist in the repo anymore. An agent that trusts this line will go looking for it, or worse, create it.
  [MEDIUM] line 8 / dead-path
    "- The API client lives in `src/api/http.ts`, routes are in `src/routes/`."
    src/routes doesn't exist in the repo anymore. An agent that trusts this line will go looking for it, or worse, create it.
  [MEDIUM] line 9 / version-mismatch
    "- Requires Node 18."
    this says Node 18, but .nvmrc says 22.
  [HIGH] line 10 / contradicted
    "- Use named exports only, never default exports."
    the rule here is "no default exports", but 5 files use export default and 1 file doesn't, for example src/components/cart.tsx, src/components/checkout.tsx, src/components/orders.tsx and 2 more. The code settled this differently, and agents tend to obey the file anyway.
  [MEDIUM] line 11 / dead-path
    "- See [the architecture notes](docs/architecture.md)."
    docs/architecture.md doesn't exist in the repo anymore. An agent that trusts this line will go looking for it, or worse, create it.
  [MEDIUM] line 12 / missing-target
    "- Run `make seed` to load sample data."
    `make seed` needs a Makefile, and the repo doesn't have one.
  [MEDIUM] line 14 / dead-import
    "@docs/conventions.md"
    @docs/conventions.md pulls another file into the agent's instructions, but there is no file there. The agent silently gets less than you think.

13 findings, 4 high.
```

## Why this exists

Coding agents treat their instruction file as the truth. When a study in October 2026 gave Claude Code and Codex projects where the instruction file and the code disagreed, the agents went with the file in about 90% of their choices. A separate look at public repos found that almost a quarter of instruction files mention code that's gone.

Nothing breaks when one of these files goes stale. Tests still pass and the build still works. The agent just quietly installs with npm in a pnpm project, writes Jest tests next to Vitest ones, or brings default exports back into code that dropped them a year ago. Then you fix it by hand and wonder why it keeps happening.

There are already linters that check whether the paths in these files exist. I wanted one that also checks the rules. mirage reads what the repo uses (the lockfile, the `packageManager` field, the dependencies, the config files, `.nvmrc`, `pyproject.toml`) and compares it to what the instructions say. For style rules it reads the code and counts. If the file says "named exports only" and 41 files use `export default`, you see both numbers and which files they are.

## Install

Not published to npm yet, so clone and build it:

```bash
git clone https://github.com/rohancoding5/mirage.git
cd mirage
npm install
npm run build
node dist/cli.js /path/to/your/project
```

It needs Node 18 or newer. Everything runs offline unless you pass `--semantic`.

## Usage

```bash
mirage
mirage ./my-app --semantic
mirage . --add-tiebreaker
mirage . --json > mirage.json
```

mirage reads `AGENTS.md` and `CLAUDE.md` anywhere in the repo, plus `CLAUDE.local.md`, `.claude/CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.cursor/rules/*.mdc`, `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`, `.windsurfrules`, `.windsurf/rules/` and `.clinerules/`. When a CLAUDE.md pulls in other files with `@path/to/file.md`, it follows those too.

It exits with 1 when something is high, so you can run it in CI and catch a stale line in the same pull request that made it stale.

### Options

```
[path]            project folder to check (default: the current folder)
--semantic        have Claude turn the rest of your rules into patterns,
                  then count them against the code, needs ANTHROPIC_API_KEY
--add-tiebreaker  add a short section telling the agent to follow the code
                  when the two disagree, if no file says that yet
--strict          exit with 1 on any finding, not only high ones
--json            print JSON instead of the report
--help            show this message
```

## What it checks

- **Package manager.** The file says `npm install` or "use yarn", but the lockfile or the `packageManager` field says something else.
- **Test runner, formatter and linter.** The file points at Jest, Mocha, Prettier, ESLint, Black or flake8, nothing sets that tool up, and a rival tool (Vitest, Biome, Ruff and so on) is set up. If no rival is set up, a command that runs the tool is still flagged as not set up.
- **Scripts and targets.** `npm run x`, `pnpm x`, `yarn x`, `bun run x`, `make x` and `just x` that don't exist in any `package.json`, Makefile or justfile. Binaries like `pnpm tsx` are left alone.
- **Paths.** Files and folders in backticks or links that aren't in the repo. Example paths ("don't create files like `src/foo.ts`") and anything in `node_modules`, `dist` and similar folders are skipped.
- **Imports.** `@file` lines in a CLAUDE.md that point at nothing, so the agent gets less than you think.
- **Versions.** "Node 18" when `.nvmrc` or `engines` says 22, or "Python 3.10" when `requires-python` or `.python-version` says 3.12.
- **Module system.** The file talks about CommonJS or `require()` in a package with `"type": "module"`.
- **Style rules, counted.** Rules like no default exports, no `console.log`, no `any`, use logging instead of `print`, f-strings over `.format()`, async/await over `.then()`, and tabs over spaces. mirage counts the files that follow the rule and the files that break it. If most of the code breaks it, the rule is called out as contradicted. If only a few files break it, you get a low note listing them.
- **Split instructions.** The repo has both CLAUDE.md and AGENTS.md, and CLAUDE.md never imports AGENTS.md, so Claude and every other agent follow different rules.
- **No tiebreaker.** Nothing tells the agent what to do when the file and the code disagree. `--add-tiebreaker` appends a short section that says to follow the code and point out the line that's out of date.

Lines that say what not to do ("use pnpm, not npm", "we moved away from Jest") count as agreeing with the code, not against it.

### With Claude

The built-in style checks cover common rules. Your file probably has others, like "log with structlog" or "never import from lodash directly". With `--semantic`, mirage sends only the instruction files and the list of file extensions to Claude. Claude writes a pair of patterns for each checkable rule: one that matches code following it, one that matches code breaking it. mirage then runs those patterns over your code itself and counts, the same way it does for the built-in rules.

So Claude never sees your code and never decides that something is wrong. It only translates rules into searches, and the counts come from your files.

## Known limitations

- Style checks use regular expressions over whole files, not a parser. A pattern inside a comment or a string still counts.
- Paths in prose without backticks or links aren't checked, and a path is only checked if it has a folder in it, so `config.ts` on its own is skipped.
- Tool detection reads `package.json`, Python config files and the usual config file names. A tool installed globally or set up in some other way looks absent.
- Monorepos are read as one project. A script that exists in any `package.json` counts as existing.
- The tiebreaker comes from one study. It helped a lot there, but keeping the file up to date is still the better fix.

## Development

```bash
git clone https://github.com/rohancoding5/mirage.git
cd mirage
npm install
npm test
```

`npm test` builds the project and runs the suite with Node's built-in test runner. Every test builds a small repo in a temp folder and scans it. The Claude test points the Anthropic SDK at a local HTTP server, so it checks the request and the counting without spending anything.

## License

MIT
