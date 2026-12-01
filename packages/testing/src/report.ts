/** The standard test report (spec/artifact.md "Test report"): JSON plus a human summary. */

export type CheckStatus = "passed" | "failed" | "warning" | "skipped";

export interface ReportCheck {
  name: string;
  status: CheckStatus;
  message: string;
}

export const SECTION_NAMES = [
  "Manifest Validation",
  "Action Registration",
  "Input Validation",
  "Output Validation",
  "Permission Validation",
  "Security Checks",
  "Execution Tests",
] as const;

export type SectionName = (typeof SECTION_NAMES)[number];

export interface ReportSection {
  name: SectionName;
  status: CheckStatus;
  checks: ReportCheck[];
}

export interface TestReport {
  format: "tapaworker.test-report/1";
  resource: { id: string; version: string };
  sdk: { language: "typescript" | "python"; name: string; version: string };
  generated_at: string;
  sections: ReportSection[];
  summary: { passed: number; failed: number; warnings: number; skipped: number };
  result: "READY_FOR_REVIEW" | "NOT_READY";
}

/** Collects checks per section and produces the report. */
export class ReportBuilder {
  private readonly sections = new Map<SectionName, ReportCheck[]>(SECTION_NAMES.map((n) => [n, []]));

  add(section: SectionName, name: string, status: CheckStatus, message = ""): this {
    (this.sections.get(section) as ReportCheck[]).push({ name, status, message });
    return this;
  }

  pass(section: SectionName, name: string, message = ""): this {
    return this.add(section, name, "passed", message);
  }
  fail(section: SectionName, name: string, message: string): this {
    return this.add(section, name, "failed", message);
  }
  warn(section: SectionName, name: string, message: string): this {
    return this.add(section, name, "warning", message);
  }
  skip(section: SectionName, name: string, message: string): this {
    return this.add(section, name, "skipped", message);
  }

  has(section: SectionName): boolean {
    return (this.sections.get(section) ?? []).length > 0;
  }

  build(meta: { resource: TestReport["resource"]; sdk: TestReport["sdk"]; generatedAt?: string }): TestReport {
    const sections: ReportSection[] = SECTION_NAMES.map((name) => {
      const checks = this.sections.get(name) as ReportCheck[];
      return { name, status: sectionStatus(checks), checks };
    });
    const all = sections.flatMap((s) => s.checks);
    const summary = {
      passed: all.filter((c) => c.status === "passed").length,
      failed: all.filter((c) => c.status === "failed").length,
      warnings: all.filter((c) => c.status === "warning").length,
      skipped: all.filter((c) => c.status === "skipped").length,
    };
    return {
      format: "tapaworker.test-report/1",
      resource: meta.resource,
      sdk: meta.sdk,
      generated_at: meta.generatedAt ?? new Date().toISOString(),
      sections,
      summary,
      result: summary.failed === 0 ? "READY_FOR_REVIEW" : "NOT_READY",
    };
  }
}

export function sectionStatus(checks: ReportCheck[]): CheckStatus {
  if (checks.length === 0) return "skipped";
  if (checks.some((c) => c.status === "failed")) return "failed";
  if (checks.some((c) => c.status === "warning")) return "warning";
  if (checks.every((c) => c.status === "skipped")) return "skipped";
  return "passed";
}

export interface FormatOptions {
  /** Colour functions (e.g. picocolors); identity by default. */
  colors?: { green(s: string): string; red(s: string): string; yellow(s: string): string; dim(s: string): string; bold(s: string): string };
  /** Print every check, not only failures and warnings. */
  verbose?: boolean;
}

const plain = { green: (s: string) => s, red: (s: string) => s, yellow: (s: string) => s, dim: (s: string) => s, bold: (s: string) => s };

/** The human summary: one line per section, then the checks that need attention, then the result. */
export function formatReport(report: TestReport, options: FormatOptions = {}): string {
  const c = options.colors ?? plain;
  const label: Record<CheckStatus, string> = {
    passed: c.green("PASSED"),
    failed: c.red("FAILED"),
    warning: c.yellow("PASSED WITH WARNINGS"),
    skipped: c.dim("SKIPPED"),
  };
  const mark: Record<CheckStatus, string> = { passed: c.green("✓"), failed: c.red("✗"), warning: c.yellow("!"), skipped: c.dim("-") };
  const width = Math.max(...report.sections.map((s) => s.name.length)) + 1;
  const lines: string[] = [];
  for (const s of report.sections) {
    const counts = s.checks.length ? c.dim(` (${s.checks.filter((x) => x.status === "passed").length}/${s.checks.length})`) : "";
    lines.push(`${(s.name + ":").padEnd(width + 1)}${label[s.status]}${counts}`);
    for (const check of s.checks) {
      if (!options.verbose && (check.status === "passed" || (check.status === "skipped" && s.status !== "skipped"))) continue;
      if (!options.verbose && s.status === "skipped" && s.checks.length === 1) {
        lines.push(`    ${c.dim(check.message)}`);
        continue;
      }
      const msg = check.message ? c.dim(` ${check.message}`) : "";
      lines.push(`  ${mark[check.status]} ${check.name}${msg}`);
    }
  }
  const { passed, failed, warnings, skipped } = report.summary;
  lines.push("");
  lines.push(c.dim(`${passed} passed, ${failed} failed, ${warnings} warnings, ${skipped} skipped`));
  lines.push(
    `Result: ${report.result === "READY_FOR_REVIEW" ? c.bold(c.green("READY FOR REVIEW")) : c.bold(c.red("NOT READY"))}`,
  );
  return lines.join("\n");
}
