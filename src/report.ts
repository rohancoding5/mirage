import type { Result, Severity } from "./types.js";

const LABEL: Record<Severity, string> = { high: "HIGH", medium: "MEDIUM", low: "LOW" };

export function renderResult(result: Result, shownRoot = result.root): string {
  const lines: string[] = [];
  const n = result.files.length;
  lines.push(`mirage read ${n} instruction file${n === 1 ? "" : "s"} in ${shownRoot}`);
  lines.push("");
  for (const note of result.notes) lines.push(`note: ${note}`);
  if (result.notes.length) lines.push("");

  if (n === 0) return lines.join("\n").trimEnd();
  if (result.findings.length === 0) {
    lines.push("every line mirage could check still matches the code.");
    return lines.join("\n");
  }

  let current = "";
  for (const finding of result.findings) {
    if (finding.file !== current) {
      if (current) lines.push("");
      lines.push(finding.file);
      current = finding.file;
    }
    const where = finding.line === null ? "whole file" : `line ${finding.line}`;
    lines.push(`  [${LABEL[finding.severity]}] ${where} / ${finding.rule}`);
    if (finding.quote) lines.push(`    "${finding.quote.length > 110 ? finding.quote.slice(0, 107) + "..." : finding.quote}"`);
    lines.push(`    ${finding.detail}`);
  }

  const high = result.findings.filter((f) => f.severity === "high").length;
  const count = result.findings.length;
  lines.push("");
  lines.push(`${count} finding${count === 1 ? "" : "s"}, ${high} high.`);
  return lines.join("\n");
}
