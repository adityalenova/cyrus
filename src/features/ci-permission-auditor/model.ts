/* ══ ci-permission-auditor/model.ts — GitHub Actions workflow & CI least-privilege auditor ══ */

export type AuditSeverity = "critical" | "high" | "medium" | "low";

export interface WorkflowStepSpec {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
}

export interface WorkflowJobSpec {
  id: string;
  permissions?: "write-all" | "read-all" | Record<string, "read" | "write" | "none">;
  steps: WorkflowStepSpec[];
}

export interface WorkflowSpec {
  name: string;
  triggers: string[];
  permissions?: "write-all" | "read-all" | Record<string, "read" | "write" | "none">;
  jobs: WorkflowJobSpec[];
}

export interface CiAuditFinding {
  ruleId: "BROAD_PERMISSIONS" | "UNPINNED_ACTION" | "PRT_UNTRUSTED_CHECKOUT" | "SCRIPT_INJECTION";
  severity: AuditSeverity;
  jobId: string;
  stepIndex?: number;
  message: string;
  remediation: string;
}

export interface JobPermissionRecommendation {
  jobId: string;
  recommendedPermissions: Record<string, "read" | "write">;
}

export interface CiAuditReport {
  workflowName: string;
  riskScore: number; // 0..100
  findings: CiAuditFinding[];
  recommendations: JobPermissionRecommendation[];
}

const SHA_40_RE = /^[a-f0-9]{40}$/i;

const UNTRUSTED_EXPR_PATTERNS: RegExp[] = [
  /\$\{\{\s*github\.event\.issue\.title\s*\}\}/i,
  /\$\{\{\s*github\.event\.issue\.body\s*\}\}/i,
  /\$\{\{\s*github\.event\.pull_request\.title\s*\}\}/i,
  /\$\{\{\s*github\.event\.pull_request\.body\s*\}\}/i,
  /\$\{\{\s*github\.event\.comment\.body\s*\}\}/i,
  /\$\{\{\s*github\.head_ref\s*\}\}/i,
];

const SEVERITY_WEIGHT: Record<AuditSeverity, number> = {
  critical: 35,
  high: 20,
  medium: 10,
  low: 5,
};

export function isPinnedActionRef(uses: string): boolean {
  const trimmed = uses.trim();
  if (trimmed.startsWith("./") || trimmed.startsWith("docker://")) return true;
  const atIdx = trimmed.lastIndexOf("@");
  if (atIdx === -1) return false;
  const ref = trimmed.slice(atIdx + 1);
  return SHA_40_RE.test(ref);
}

function inferMinimalPermissions(job: WorkflowJobSpec): Record<string, "read" | "write"> {
  const perms: Record<string, "read" | "write"> = { contents: "read" };
  for (const step of job.steps) {
    const uses = (step.uses ?? "").toLowerCase();
    const run = (step.run ?? "").toLowerCase();
    if (uses.includes("gh-release") || run.includes("gh pr comment") || run.includes("gh issue comment")) {
      perms["pull-requests"] = "write";
    }
    if (uses.includes("upload-sarif") || uses.includes("codeql-action")) {
      perms["security-events"] = "write";
    }
    if (uses.includes("configure-aws-credentials") || uses.includes("auth")) {
      perms["id-token"] = "write";
    }
  }
  return perms;
}

export function auditWorkflowPermissions(workflow: WorkflowSpec): CiAuditReport {
  const findings: CiAuditFinding[] = [];
  const recommendations: JobPermissionRecommendation[] = [];
  const hasPrTarget = workflow.triggers.some((t) => t.trim().toLowerCase() === "pull_request_target");

  if (!workflow.permissions && workflow.jobs.some((j) => !j.permissions)) {
    findings.push({
      ruleId: "BROAD_PERMISSIONS",
      severity: "medium",
      jobId: "*",
      message: "Workflow lacks an explicit top-level or per-job permissions block.",
      remediation: "Add `permissions: { contents: read }` at workflow or job level.",
    });
  } else if (workflow.permissions === "write-all") {
    findings.push({
      ruleId: "BROAD_PERMISSIONS",
      severity: "high",
      jobId: "*",
      message: "Workflow grants `permissions: write-all`.",
      remediation: "Replace `write-all` with explicit least-privilege scopes.",
    });
  }

  for (const job of workflow.jobs) {
    if (job.permissions === "write-all") {
      findings.push({
        ruleId: "BROAD_PERMISSIONS",
        severity: "high",
        jobId: job.id,
        message: `Job '${job.id}' grants 'write-all' permissions.`,
        remediation: "Restrict job permissions to only required scopes.",
      });
    }

    recommendations.push({
      jobId: job.id,
      recommendedPermissions: inferMinimalPermissions(job),
    });

    job.steps.forEach((step, idx) => {
      if (step.uses && !isPinnedActionRef(step.uses)) {
        findings.push({
          ruleId: "UNPINNED_ACTION",
          severity: "medium",
          jobId: job.id,
          stepIndex: idx,
          message: `Action '${step.uses}' is not pinned to a 40-character commit SHA.`,
          remediation: "Pin third-party actions to an immutable 40-char commit SHA.",
        });
      }

      if (hasPrTarget && step.uses?.includes("actions/checkout")) {
        const refVal = step.with?.ref ?? "";
        if (/pull_request\.head\.(sha|ref)|github\.event\.pull_request/i.test(refVal)) {
          findings.push({
            ruleId: "PRT_UNTRUSTED_CHECKOUT",
            severity: "critical",
            jobId: job.id,
            stepIndex: idx,
            message: "Checking out untrusted PR head inside `pull_request_target` workflow.",
            remediation: "Avoid checking out PR head in `pull_request_target`, or switch trigger to `pull_request`.",
          });
        }
      }

      if (step.run) {
        for (const pat of UNTRUSTED_EXPR_PATTERNS) {
          if (pat.test(step.run)) {
            findings.push({
              ruleId: "SCRIPT_INJECTION",
              severity: "critical",
              jobId: job.id,
              stepIndex: idx,
              message: "Untrusted GitHub event expression interpolated directly in `run:` shell script.",
              remediation: "Pass expression via `env:` variable and quote it in shell.",
            });
            break;
          }
        }
      }
    });
  }

  const order: Record<AuditSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  findings.sort(
    (a, b) => order[a.severity] - order[b.severity] || a.jobId.localeCompare(b.jobId),
  );

  const rawScore = findings.reduce((s, f) => s + SEVERITY_WEIGHT[f.severity], 0);
  const riskScore = Math.min(100, rawScore);

  return {
    workflowName: workflow.name,
    riskScore,
    findings,
    recommendations,
  };
}
