import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Finding, InstructionFile } from "./types.js";

export interface Convention {
  label: string;
  extensions: string[];
  follows: RegExp | null;
  breaks: RegExp;
  breakWords: string;
  skipTests?: boolean;
}

interface Detector extends Convention {
  trigger: RegExp;
}

const JS = ["js", "jsx", "ts", "tsx", "mjs", "cjs"];
const TS = ["ts", "tsx"];
const PY = ["py"];
const NOT = "(?:no|avoid|don'?t use|do not use|never use|never|stop using)";

export const DETECTORS: Detector[] = [
  {
    trigger: new RegExp(`${NOT}\\s+default exports?|named exports only|only named exports|prefer named exports`, "i"),
    label: "no default exports",
    extensions: JS,
    follows: /^\s*export\s+(?:const|let|function|class|async|type|interface|enum|\{)/m,
    breaks: /^\s*export\s+default\b/m,
    breakWords: "use export default",
  },
  {
    trigger: new RegExp(`${NOT}\\s+\`?console\\.log`, "i"),
    label: "no console.log",
    extensions: JS,
    follows: null,
    breaks: /\bconsole\.log\(/,
    breakWords: "call console.log",
    skipTests: true,
  },
  {
    trigger: new RegExp(`${NOT}\\s+(?:\`any\`|the any type|any types?\\b)`, "i"),
    label: "no any",
    extensions: TS,
    follows: null,
    breaks: /:\s*any\b|\bas any\b|<any>/,
    breakWords: "use any",
  },
  {
    trigger: /\buse\s+`?print(?:\(\))?`?\s+(?:for|to|statements|instead)/i,
    label: "use print",
    extensions: PY,
    follows: /\bprint\(/,
    breaks: /\blogging\.(?:getLogger|info|debug|warning|error)\b|\bgetLogger\(/,
    breakWords: "log through the logging module",
  },
  {
    trigger: new RegExp(`\\buse\\s+(?:the\\s+)?\`?logging\`?(?:\\s+module)?\\b|${NOT}\\s+(?:\`print(?:\\(\\))?\`|print\\(\\)|print statements|print\\s+for\\b)`, "i"),
    label: "use logging, not print",
    extensions: PY,
    follows: /\blogging\.|\bgetLogger\(/,
    breaks: /^\s*print\(/m,
    breakWords: "call print",
    skipTests: true,
  },
  {
    trigger: new RegExp(`(?:use|prefer)\\s+f-strings|${NOT}\\s+\`?\\.format\\(`, "i"),
    label: "f-strings",
    extensions: PY,
    follows: /\bf["']/,
    breaks: /["']\s*\.format\(/,
    breakWords: "use .format()",
  },
  {
    trigger: new RegExp(`(?:async\\/await|await)\\s+(?:instead of|over|rather than|not)\\s+\`?\\.?then|${NOT}\\s+\`?\\.then`, "i"),
    label: "async/await over .then",
    extensions: JS,
    follows: /\bawait\b/,
    breaks: /\.then\(/,
    breakWords: "chain .then()",
  },
  {
    trigger: /\b(?:indent with|use)\s+tabs\b/i,
    label: "tabs for indentation",
    extensions: [...JS, ...PY, "go", "rs", "css", "scss", "json"],
    follows: /^\t/m,
    breaks: /^ {2,}\S/m,
    breakWords: "indent with spaces",
  },
];

const TEST_FILE = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.\w+$|(^|\/)test_[^/]+\.py$|_test\.py$/;
const SKIP_FILE = /\.min\.\w+$|\.d\.ts$|(^|\/)\w+\.config\.\w+$/;
const MAX_BYTES = 300_000;
const MAX_FILES = 4000;

export class SourceReader {
  private cache = new Map<string, string | null>();
  constructor(private root: string, private files: string[]) {}

  pick(extensions: string[], skipTests: boolean): string[] {
    const wanted = new Set(extensions.map((e) => e.toLowerCase()));
    return this.files
      .filter((f) => wanted.has(f.split(".").pop()?.toLowerCase() ?? "") && !SKIP_FILE.test(f) && !(skipTests && TEST_FILE.test(f)))
      .slice(0, MAX_FILES);
  }

  async read(file: string): Promise<string | null> {
    if (this.cache.has(file)) return this.cache.get(file) ?? null;
    const text = await readFile(join(this.root, file), "utf8").then((t) => (t.length > MAX_BYTES ? null : t)).catch(() => null);
    this.cache.set(file, text);
    return text;
  }
}

export interface Tally {
  follow: string[];
  break: string[];
}

export async function tally(convention: Convention, reader: SourceReader): Promise<Tally> {
  const result: Tally = { follow: [], break: [] };
  for (const file of reader.pick(convention.extensions, convention.skipTests ?? false)) {
    const text = await reader.read(file);
    if (text === null) continue;
    if (convention.breaks.test(text)) result.break.push(file);
    else if (convention.follows === null || convention.follows.test(text)) result.follow.push(file);
  }
  return result;
}

function examples(files: string[]): string {
  const shown = files.slice(0, 3).join(", ");
  return files.length > 3 ? `${shown} and ${files.length - 3} more` : shown;
}

export function judge(file: InstructionFile, line: number, convention: Convention, counts: Tally, source: "built-in" | "claude"): Finding | null {
  const breaking = counts.break.length;
  const following = counts.follow.length;
  if (breaking === 0) return null;
  const quote = file.lines[line - 1].trim();
  const how = source === "claude" ? " Claude wrote the pattern for this rule, mirage counted the files." : "";
  const plural = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
  if (breaking >= 3 && breaking > following) {
    return {
      file: file.short,
      line,
      severity: "high",
      rule: "contradicted",
      quote,
      detail: `the rule here is "${convention.label}", but ${plural(breaking)} ${convention.breakWords} and ${plural(following)} ${following === 1 ? "doesn't" : "don't"}, for example ${examples(counts.break)}. The code settled this differently, and agents tend to obey the file anyway.${how}`,
    };
  }
  return {
    file: file.short,
    line,
    severity: "low",
    rule: "partly-followed",
    quote,
    detail: `the rule here is "${convention.label}", and most of the code agrees. The exceptions, ${plural(breaking)}: ${examples(counts.break)}.${how}`,
  };
}

export async function checkConventions(file: InstructionFile, reader: SourceReader): Promise<{ findings: Finding[]; checkedLines: Set<number> }> {
  const findings: Finding[] = [];
  const checkedLines = new Set<number>();
  for (let index = 0; index < file.lines.length; index++) {
    if (file.fenced[index]) continue;
    for (const detector of DETECTORS) {
      if (!detector.trigger.test(file.lines[index])) continue;
      checkedLines.add(index + 1);
      const result = judge(file, index + 1, detector, await tally(detector, reader), "built-in");
      if (result) findings.push(result);
      break;
    }
  }
  return { findings, checkedLines };
}
