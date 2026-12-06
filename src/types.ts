export type Severity = "low" | "medium" | "high";

export interface InstructionFile {
  path: string;
  short: string;
  lines: string[];
  fenced: boolean[];
  importedFrom: string | null;
}

export interface Finding {
  file: string;
  line: number | null;
  severity: Severity;
  rule: string;
  quote: string;
  detail: string;
}

export interface Result {
  root: string;
  files: string[];
  findings: Finding[];
  notes: string[];
}
