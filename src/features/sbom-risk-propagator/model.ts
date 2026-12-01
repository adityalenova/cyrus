/* ══ sbom-risk-propagator/model.ts — pure deterministic SBOM & license risk engine ══ */

export type LicenseCategory = "permissive" | "weak-copyleft" | "strong-copyleft" | "proprietary" | "unknown";

export interface VulnerabilityAdvisory {
  id: string;
  cvss: number; // 0..10
  reachable?: boolean;
}

export interface PackageNode {
  id: string; // e.g. "pkg@1.2.3"
  name: string;
  version: string;
  license: string;
  direct?: boolean;
  advisories: VulnerabilityAdvisory[];
}

export interface DependencyEdge {
  from: string;
  to: string;
}

export interface PropagationOptions {
  hopDecay?: number; // default 0.75 per hop
  unreachableWeight?: number; // default 0.35
}

export interface LicenseContaminationPath {
  packageId: string;
  sourceLicense: string;
  sourcePackageId: string;
  path: string[];
}

export interface PackageRiskReport {
  packageId: string;
  directRisk: number;
  transitiveRisk: number;
  effectiveRisk: number;
  licenseCategory: LicenseCategory;
  contaminatedBy: LicenseContaminationPath[];
}

export interface RemediationCandidate {
  directPackageId: string;
  riskEliminated: number;
  affectedPackages: string[];
}

export interface SbomPropagationResult {
  sccCount: number;
  cycles: string[][];
  reports: Record<string, PackageRiskReport>;
  contaminations: LicenseContaminationPath[];
  remediations: RemediationCandidate[];
}

const PERMISSIVE_LICENSES = new Set([
  "MIT",
  "APACHE-2.0",
  "BSD-2-CLAUSE",
  "BSD-3-CLAUSE",
  "ISC",
  "UNLICENSE",
  "CC0-1.0",
  "0BSD",
]);

const WEAK_COPYLEFT_LICENSES = new Set([
  "LGPL-2.1-ONLY",
  "LGPL-2.1-OR-LATER",
  "LGPL-3.0-ONLY",
  "LGPL-3.0-OR-LATER",
  "MPL-2.0",
  "EPL-2.0",
]);

const STRONG_COPYLEFT_LICENSES = new Set([
  "GPL-2.0-ONLY",
  "GPL-2.0-OR-LATER",
  "GPL-3.0-ONLY",
  "GPL-3.0-OR-LATER",
  "AGPL-3.0-ONLY",
  "AGPL-3.0-OR-LATER",
]);

export function classifyLicense(spdx: string): LicenseCategory {
  const norm = spdx.trim().toUpperCase();
  if (!norm || norm === "NONE" || norm === "NOASSERTION") return "unknown";
  if (PERMISSIVE_LICENSES.has(norm)) return "permissive";
  if (WEAK_COPYLEFT_LICENSES.has(norm)) return "weak-copyleft";
  if (STRONG_COPYLEFT_LICENSES.has(norm)) return "strong-copyleft";
  if (norm === "PROPRIETARY" || norm === "UNLICENSED") return "proprietary";
  return "unknown";
}

/**
 * Tarjan's Strongly Connected Components algorithm.
 * Returns SCCs in reverse topological order (dependencies before dependents when edges are from -> to).
 */
export function findStronglyConnectedComponents(
  nodeIds: string[],
  adj: Map<string, string[]>,
): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const sortedNodes = [...nodeIds].sort();

  function strongConnect(v: string): void {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(adj.get(v) ?? [])].sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      scc.sort();
      sccs.push(scc);
    }
  }

  for (const id of sortedNodes) {
    if (!indices.has(id)) {
      strongConnect(id);
    }
  }

  return sccs;
}

function computeDirectRisk(node: PackageNode, unreachableWeight: number): number {
  let maxRisk = 0;
  for (const adv of node.advisories) {
    const cvss = Math.max(0, Math.min(10, adv.cvss));
    const weight = adv.reachable === false ? unreachableWeight : 1;
    const weighted = cvss * weight;
    if (weighted > maxRisk) maxRisk = weighted;
  }
  return Number(maxRisk.toFixed(4));
}

/**
 * Propagates vulnerability risk and strong-copyleft license contamination
 * across a directed dependency graph with cycle-safe Tarjan SCC condensation.
 */
export function propagateSbomRisk(
  nodes: PackageNode[],
  edges: DependencyEdge[],
  options: PropagationOptions = {},
): SbomPropagationResult {
  const hopDecay = Math.max(0.05, Math.min(1, options.hopDecay ?? 0.75));
  const unreachableWeight = Math.max(0, Math.min(1, options.unreachableWeight ?? 0.35));

  const nodeMap = new Map<string, PackageNode>();
  const adj = new Map<string, string[]>();
  const revAdj = new Map<string, string[]>();

  for (const n of nodes) {
    nodeMap.set(n.id, n);
    adj.set(n.id, []);
    revAdj.set(n.id, []);
  }

  for (const edge of edges) {
    if (nodeMap.has(edge.from) && nodeMap.has(edge.to)) {
      adj.get(edge.from)!.push(edge.to);
      revAdj.get(edge.to)!.push(edge.from);
    }
  }

  const nodeIds = [...nodeMap.keys()];
  const sccs = findStronglyConnectedComponents(nodeIds, adj);
  const cycles = sccs.filter((scc) => {
    if (scc.length > 1) return true;
    const only = scc[0];
    return (adj.get(only) ?? []).includes(only);
  });

  const sccIndex = new Map<string, number>();
  sccs.forEach((scc, idx) => {
    for (const id of scc) sccIndex.set(id, idx);
  });

  const directRisks = new Map<string, number>();
  for (const n of nodes) {
    directRisks.set(n.id, computeDirectRisk(n, unreachableWeight));
  }

  // Tarjan emits sink SCCs first, so iterating sccs in order visits dependencies before dependents.
  const transitiveRisks = new Map<string, number>();
  for (const scc of sccs) {
    const sccIdx = sccIndex.get(scc[0])!;
    // External dependency risk flowing into this SCC
    let bestIncoming = 0;
    for (const member of scc) {
      for (const dep of adj.get(member) ?? []) {
        if (sccIndex.get(dep) !== sccIdx) {
          const depEffective = Math.max(directRisks.get(dep) ?? 0, transitiveRisks.get(dep) ?? 0);
          bestIncoming = Math.max(bestIncoming, depEffective * hopDecay);
        }
      }
    }
    // Within a cycle, every member can reach every other member at 1 hopDecay
    let bestInternal = 0;
    if (scc.length > 1) {
      for (const member of scc) {
        bestInternal = Math.max(bestInternal, (directRisks.get(member) ?? 0) * hopDecay);
      }
    }
    const sccTransitive = Number(Math.max(bestIncoming, bestInternal).toFixed(4));
    for (const member of scc) {
      transitiveRisks.set(member, sccTransitive);
    }
  }

  // Shortest-path BFS from strong-copyleft sources upstream via revAdj
  const contaminations: LicenseContaminationPath[] = [];
  const contaminatedBy = new Map<string, LicenseContaminationPath[]>();
  for (const id of nodeIds) contaminatedBy.set(id, []);

  const copyleftSources = nodes
    .filter((n) => classifyLicense(n.license) === "strong-copyleft")
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const src of copyleftSources) {
    const visited = new Set<string>([src.id]);
    const queue: Array<{ id: string; path: string[] }> = [{ id: src.id, path: [src.id] }];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const parents = [...(revAdj.get(current.id) ?? [])].sort();
      for (const parent of parents) {
        if (visited.has(parent)) continue;
        visited.add(parent);
        const nextPath = [parent, ...current.path];
        const parentNode = nodeMap.get(parent)!;
        const parentCat = classifyLicense(parentNode.license);
        if (parentCat === "permissive" || parentCat === "proprietary") {
          const entry: LicenseContaminationPath = {
            packageId: parent,
            sourceLicense: src.license,
            sourcePackageId: src.id,
            path: nextPath,
          };
          contaminations.push(entry);
          contaminatedBy.get(parent)!.push(entry);
        }
        queue.push({ id: parent, path: nextPath });
      }
    }
  }

  const reports: Record<string, PackageRiskReport> = {};
  for (const n of nodes) {
    const dRisk = directRisks.get(n.id) ?? 0;
    const tRisk = transitiveRisks.get(n.id) ?? 0;
    reports[n.id] = {
      packageId: n.id,
      directRisk: dRisk,
      transitiveRisk: tRisk,
      effectiveRisk: Number(Math.max(dRisk, tRisk).toFixed(4)),
      licenseCategory: classifyLicense(n.license),
      contaminatedBy: contaminatedBy.get(n.id) ?? [],
    };
  }

  // Remediation candidates: evaluate removing/upgrading each direct node
  const directNodes = nodes.filter((n) => n.direct).sort((a, b) => a.id.localeCompare(b.id));
  const remediations: RemediationCandidate[] = [];
  for (const dir of directNodes) {
    // BFS all reachable packages from dir
    const reachable = new Set<string>();
    const q = [dir.id];
    while (q.length > 0) {
      const curr = q.shift()!;
      if (reachable.has(curr)) continue;
      reachable.add(curr);
      for (const nxt of adj.get(curr) ?? []) {
        if (!reachable.has(nxt)) q.push(nxt);
      }
    }
    const riskEliminated = Number(
      [...reachable]
        .reduce((sum, id) => sum + (directRisks.get(id) ?? 0), 0)
        .toFixed(4),
    );
    if (riskEliminated > 0) {
      remediations.push({
        directPackageId: dir.id,
        riskEliminated,
        affectedPackages: [...reachable].sort(),
      });
    }
  }
  remediations.sort(
    (a, b) => b.riskEliminated - a.riskEliminated || a.directPackageId.localeCompare(b.directPackageId),
  );

  return {
    sccCount: sccs.length,
    cycles,
    reports,
    contaminations,
    remediations,
  };
}
