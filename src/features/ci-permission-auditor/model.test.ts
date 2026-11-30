import { describe, it, expect } from "vitest";
import { auditWorkflowPermissions, isPinnedActionRef, type WorkflowSpec } from "./model";

describe("ci-permission-auditor/model", () => {
  it("validates 40-char SHA pinning for GitHub Actions", () => {
    expect(isPinnedActionRef("actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11")).toBe(true);
    expect(isPinnedActionRef("actions/checkout@v4")).toBe(false);
    expect(isPinnedActionRef("./.github/actions/local")).toBe(true);
  });

  it("flags pull_request_target untrusted checkout, script injection, and unpinned actions", () => {
    const wf: WorkflowSpec = {
      name: "PR Triage",
      triggers: ["pull_request_target"],
      permissions: "write-all",
      jobs: [
        {
          id: "triage",
          steps: [
            {
              uses: "actions/checkout@v4",
              with: { ref: "${{ github.event.pull_request.head.sha }}" },
            },
            {
              run: "echo \"Title: ${{ github.event.pull_request.title }}\"",
            },
          ],
        },
      ],
    };

    const report = auditWorkflowPermissions(wf);
    const rules = report.findings.map((f) => f.ruleId);
    expect(rules).toContain("BROAD_PERMISSIONS");
    expect(rules).toContain("UNPINNED_ACTION");
    expect(rules).toContain("PRT_UNTRUSTED_CHECKOUT");
    expect(rules).toContain("SCRIPT_INJECTION");
    expect(report.riskScore).toBe(100);
    expect(report.recommendations[0].recommendedPermissions).toEqual({ contents: "read" });
  });

  it("reports zero findings for hardened SHA-pinned least-privilege workflows", () => {
    const wf: WorkflowSpec = {
      name: "CI",
      triggers: ["pull_request"],
      permissions: { contents: "read" },
      jobs: [
        {
          id: "test",
          permissions: { contents: "read" },
          steps: [
            { uses: "actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11" },
            { run: "npm test" },
          ],
        },
      ],
    };
    const report = auditWorkflowPermissions(wf);
    expect(report.findings).toEqual([]);
    expect(report.riskScore).toBe(0);
  });
});
