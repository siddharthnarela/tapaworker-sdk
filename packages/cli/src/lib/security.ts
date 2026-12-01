/** Security checks via @tapaworker/security (secret scanning, dependency audit, static analysis, manifest risk). */
import type { ReportBuilder } from "@tapaworker/testing";

interface Finding {
  rule: string;
  check: string;
  severity: "block" | "warn" | "info";
  message: string;
  remediation?: string;
  file?: string;
  line?: number;
}
interface SecurityReport {
  summary: { passed: boolean; block: number; warn: number; info: number };
  checks: Array<{ id: string; status: "ran" | "skipped" | "error"; note?: string; tool?: string }>;
  findings: Finding[];
}
type SecurityModule = { scanProject(dir: string, opts?: { offline?: boolean }): Promise<SecurityReport> };

export async function loadSecurity(): Promise<SecurityModule | undefined> {
  try {
    const specifier = "@tapaworker/security";
    return (await import(specifier)) as SecurityModule;
  } catch {
    return undefined;
  }
}

/** Add the security results to the report. Without the package, the section says "not run". */
export async function runSecurityChecks(projectDir: string, b: ReportBuilder, opts: { offline: boolean }): Promise<SecurityReport | undefined> {
  const mod = await loadSecurity();
  if (!mod) {
    b.skip("Security Checks", "security scan", "not run: @tapaworker/security is not installed");
    return undefined;
  }
  let report: SecurityReport;
  try {
    report = await mod.scanProject(projectDir, { offline: opts.offline });
  } catch (err) {
    b.fail("Security Checks", "security scan", `the scanner failed: ${(err as Error).message}`);
    return undefined;
  }
  for (const check of report.checks) {
    const findings = report.findings.filter((f) => f.check === check.id);
    const blocks = findings.filter((f) => f.severity === "block");
    const name = `${check.id}${check.tool ? ` (${check.tool})` : ""}`;
    if (check.status === "skipped") b.skip("Security Checks", name, check.note ?? "skipped");
    else if (check.status === "error") b.warn("Security Checks", name, `could not run: ${check.note ?? "error"}`);
    else if (blocks.length === 0) b.pass("Security Checks", name, check.note ?? "");
  }
  for (const f of report.findings) {
    if (f.severity === "info") continue;
    const where = f.file ? ` (${f.file}${f.line ? `:${f.line}` : ""})` : "";
    const msg = `${f.message}${where}${f.remediation ? `. ${f.remediation}` : ""}`;
    if (f.severity === "block") b.fail("Security Checks", f.rule, msg);
    else b.warn("Security Checks", f.rule, msg);
  }
  // Checks the scanner knows but did not list (e.g. artifact checks) are not invented here.
  return report;
}
