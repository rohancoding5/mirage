export interface Options {
  path: string;
  json: boolean;
  semantic: boolean;
  strict: boolean;
  addTiebreaker: boolean;
}

export const HELP = `mirage [path] [options]

reads CLAUDE.md, AGENTS.md, GEMINI.md, Copilot instructions and Cursor rules,
and checks each line against the code: paths that are gone, scripts that don't
exist, the wrong package manager or test runner, old versions, and style rules
the code stopped following.

  [path]            project folder to check (default: the current folder)
  --semantic        have Claude turn the rest of your rules into patterns,
                    then count them against the code, needs ANTHROPIC_API_KEY
  --add-tiebreaker  add a short section telling the agent to follow the code
                    when the two disagree, if no file says that yet
  --strict          exit with 1 on any finding, not only high ones
  --json            print JSON instead of the report
  --help            show this message

examples:
  mirage
  mirage ./my-app --semantic
  mirage . --json > mirage.json
`;

export function parseArgs(argv: string[]): Options | null {
  if (argv.includes("--help") || argv.includes("-h")) return null;
  const options: Options = { path: ".", json: false, semantic: false, strict: false, addTiebreaker: false };
  let sawPath = false;
  for (const arg of argv) {
    if (arg === "--json") options.json = true;
    else if (arg === "--semantic") options.semantic = true;
    else if (arg === "--strict") options.strict = true;
    else if (arg === "--add-tiebreaker") options.addTiebreaker = true;
    else if (arg.startsWith("-")) throw new Error(`unknown flag "${arg}", try --help`);
    else if (!sawPath) {
      options.path = arg;
      sawPath = true;
    } else throw new Error(`only one path at a time, got "${options.path}" and "${arg}"`);
  }
  return options;
}
