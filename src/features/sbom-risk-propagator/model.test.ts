import { describe, it, expect } from "vitest";
import { classifyLicense, propagateSbomRisk, type PackageNode, type DependencyEdge } from "./model";

describe("sbom-risk-propagator/model", () => {
  it("classifies SPDX licenses accurately", () => {
    expect(classifyLicense("MIT")).toBe("permissive");
    expect(classifyLicense("GPL-3.0-only")).toBe("strong-copyleft");
    expect(classifyLicense("MPL-2.0")).toBe("weak-copyleft");
    expect(classifyLicense("NOASSERTION")).toBe("unknown");
  });

  it("propagates transitive CVSS risk with hop decay and reachability", () => {
    const nodes: PackageNode[] = [
      { id: "app@1.0.0", name: "app", version: "1.0.0", license: "MIT", direct: true, advisories: [] },
      { id: "mid@1.0.0", name: "mid", version: "1.0.0", license: "MIT", advisories: [] },
      {
        id: "leaf@1.0.0",
        name: "leaf",
        version: "1.0.0",
        license: "MIT",
        advisories: [{ id: "CVE-1", cvss: 8.0, reachable: true }],
      },
    ];
    const edges: DependencyEdge[] = [
      { from: "app@1.0.0", to: "mid@1.0.0" },
      { from: "mid@1.0.0", to: "leaf@1.0.0" },
    ];
    const res = propagateSbomRisk(nodes, edges, { hopDecay: 0.5 });
    expect(res.reports["leaf@1.0.0"].effectiveRisk).toBe(8);
    expect(res.reports["mid@1.0.0"].transitiveRisk).toBe(4);
    expect(res.reports["app@1.0.0"].transitiveRisk).toBe(2);
    expect(res.remediations[0].directPackageId).toBe("app@1.0.0");
  });

  it("handles dependency cycles safely via Tarjan SCC", () => {
    const nodes: PackageNode[] = [
      { id: "a@1", name: "a", version: "1", license: "MIT", direct: true, advisories: [] },
      {
        id: "b@1",
        name: "b",
        version: "1",
        license: "MIT",
        advisories: [{ id: "CVE-2", cvss: 10, reachable: false }],
      },
    ];
    const edges: DependencyEdge[] = [
      { from: "a@1", to: "b@1" },
      { from: "b@1", to: "a@1" },
    ];
    const res = propagateSbomRisk(nodes, edges, { hopDecay: 0.8, unreachableWeight: 0.4 });
    expect(res.cycles).toHaveLength(1);
    expect(res.reports["b@1"].directRisk).toBe(4);
    expect(res.reports["a@1"].transitiveRisk).toBe(3.2);
  });

  it("detects shortest copyleft license contamination paths", () => {
    const nodes: PackageNode[] = [
      { id: "root@1", name: "root", version: "1", license: "Apache-2.0", direct: true, advisories: [] },
      { id: "util@1", name: "util", version: "1", license: "MIT", advisories: [] },
      { id: "gpl@1", name: "gpl", version: "1", license: "GPL-3.0-only", advisories: [] },
    ];
    const edges: DependencyEdge[] = [
      { from: "root@1", to: "util@1" },
      { from: "util@1", to: "gpl@1" },
      { from: "root@1", to: "gpl@1" },
    ];
    const res = propagateSbomRisk(nodes, edges);
    const rootContam = res.reports["root@1"].contaminatedBy;
    expect(rootContam).toHaveLength(1);
    expect(rootContam[0].path).toEqual(["root@1", "gpl@1"]);
  });
});
