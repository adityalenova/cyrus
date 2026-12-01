import { describe, it, expect } from "vitest";
import { analyzeContributorResilience, simulateContributorAttrition, type ContributionEdge } from "./model";

describe("contributor-graph-resilience/model", () => {
  const edges: ContributionEdge[] = [
    { contributorId: "alice", moduleId: "auth", weight: 90 },
    { contributorId: "alice", moduleId: "core", weight: 50 },
    { contributorId: "bob", moduleId: "core", weight: 50 },
    { contributorId: "bob", moduleId: "ui", weight: 80 },
    { contributorId: "carol", moduleId: "ui", weight: 20 },
  ];

  it("computes bus factors and bottleneck centrality scores", () => {
    const res = analyzeContributorResilience(edges);
    const auth = res.modules.find((m) => m.moduleId === "auth")!;
    const core = res.modules.find((m) => m.moduleId === "core")!;
    expect(auth.busFactor50).toBe(1);
    expect(auth.busFactor80).toBe(1);
    expect(core.busFactor50).toBe(1);
    expect(core.busFactor80).toBe(2);
    expect(res.contributors[0].contributorId).toBe("alice");
    expect(res.contributors[0].soleOwnerModules).toEqual(["auth"]);
  });

  it("recommends adjacent cross-training candidates for low bus-factor modules", () => {
    const res = analyzeContributorResilience(edges);
    const authRec = res.recommendations.find((r) => r.moduleId === "auth");
    expect(authRec?.candidateContributorId).toBe("bob");
    expect(res.recommendations.some((r) => r.moduleId === "ui")).toBe(true);
  });

  it("simulates k-attrition and identifies orphaned & SPOF modules", () => {
    const sim = simulateContributorAttrition(edges, ["alice"]);
    expect(sim.orphanedModules).toEqual(["auth"]);
    expect(sim.singlePointOfFailureModules).toEqual(["core"]);
    expect(sim.remainingCoverageRatio).toBeCloseTo(150 / 290, 4);
  });
});
