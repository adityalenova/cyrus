/* ══ contributor-graph-resilience/model.ts — bipartite contributor-module resilience simulator ══ */

export interface ContributionEdge {
  contributorId: string;
  moduleId: string;
  weight: number; // commits/reviews weight > 0
}

export interface ModuleBusFactor {
  moduleId: string;
  totalWeight: number;
  busFactor50: number; // min contributors covering >= 50% ownership
  busFactor80: number; // min contributors covering >= 80% ownership
  topOwnerId: string | null;
  topOwnerShare: number;
}

export interface ContributorCentrality {
  contributorId: string;
  totalWeight: number;
  moduleCount: number;
  soleOwnerModules: string[];
  bottleneckScore: number; // sum of ownership shares across modules
}

export interface CrossTrainingPairing {
  moduleId: string;
  candidateContributorId: string;
  adjacentSharedModules: number;
  reason: string;
}

export interface AttritionSimulationResult {
  removedContributors: string[];
  orphanedModules: string[];
  singlePointOfFailureModules: string[];
  remainingCoverageRatio: number;
}

export interface ResilienceAnalysis {
  modules: ModuleBusFactor[];
  contributors: ContributorCentrality[];
  recommendations: CrossTrainingPairing[];
}

function minContributorsForThreshold(sortedWeights: number[], total: number, ratio: number): number {
  if (total <= 0 || sortedWeights.length === 0) return 0;
  const target = total * ratio;
  let acc = 0;
  for (let i = 0; i < sortedWeights.length; i++) {
    acc += sortedWeights[i];
    if (acc + 1e-9 >= target) return i + 1;
  }
  return sortedWeights.length;
}

export function analyzeContributorResilience(edges: ContributionEdge[]): ResilienceAnalysis {
  const moduleWeights = new Map<string, Map<string, number>>();
  const contribModules = new Map<string, Map<string, number>>();

  for (const e of edges) {
    if (e.weight <= 0) continue;
    if (!moduleWeights.has(e.moduleId)) moduleWeights.set(e.moduleId, new Map());
    const mMap = moduleWeights.get(e.moduleId)!;
    mMap.set(e.contributorId, (mMap.get(e.contributorId) ?? 0) + e.weight);

    if (!contribModules.has(e.contributorId)) contribModules.set(e.contributorId, new Map());
    const cMap = contribModules.get(e.contributorId)!;
    cMap.set(e.moduleId, (cMap.get(e.moduleId) ?? 0) + e.weight);
  }

  const modules: ModuleBusFactor[] = [];
  const soleOwners = new Map<string, string[]>();

  for (const moduleId of [...moduleWeights.keys()].sort()) {
    const owners = [...moduleWeights.get(moduleId)!.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    const totalWeight = owners.reduce((s, [, w]) => s + w, 0);
    const weightsOnly = owners.map(([, w]) => w);
    const topOwnerId = owners[0]?.[0] ?? null;
    const topOwnerShare = totalWeight > 0 && owners[0] ? Number((owners[0][1] / totalWeight).toFixed(4)) : 0;

    if (owners.length === 1 && topOwnerId) {
      if (!soleOwners.has(topOwnerId)) soleOwners.set(topOwnerId, []);
      soleOwners.get(topOwnerId)!.push(moduleId);
    }

    modules.push({
      moduleId,
      totalWeight,
      busFactor50: minContributorsForThreshold(weightsOnly, totalWeight, 0.5),
      busFactor80: minContributorsForThreshold(weightsOnly, totalWeight, 0.8),
      topOwnerId,
      topOwnerShare,
    });
  }

  const contributors: ContributorCentrality[] = [];
  for (const contributorId of [...contribModules.keys()].sort()) {
    const mods = contribModules.get(contributorId)!;
    let totalWeight = 0;
    let bottleneckScore = 0;

    for (const [modId, w] of mods.entries()) {
      totalWeight += w;
      const modTotal = [...moduleWeights.get(modId)!.values()].reduce((s, x) => s + x, 0);
      if (modTotal > 0) bottleneckScore += w / modTotal;
    }

    contributors.push({
      contributorId,
      totalWeight,
      moduleCount: mods.size,
      soleOwnerModules: (soleOwners.get(contributorId) ?? []).sort(),
      bottleneckScore: Number(bottleneckScore.toFixed(4)),
    });
  }

  contributors.sort((a, b) => b.bottleneckScore - a.bottleneckScore || a.contributorId.localeCompare(b.contributorId));

  // Recommend cross-training for low bus-factor modules (busFactor80 <= 1)
  const recommendations: CrossTrainingPairing[] = [];
  for (const mod of modules) {
    if (mod.busFactor80 > 1 || !mod.topOwnerId) continue;
    const ownerMods = contribModules.get(mod.topOwnerId) ?? new Map();
    const currentOwners = new Set(moduleWeights.get(mod.moduleId)?.keys() ?? []);

    let bestCandidate: string | null = null;
    let bestOverlap = 0;

    for (const [candId, candMods] of contribModules.entries()) {
      if (currentOwners.has(candId)) continue;
      let overlap = 0;
      for (const m of candMods.keys()) {
        if (ownerMods.has(m)) overlap += 1;
      }
      if (overlap > bestOverlap || (overlap === bestOverlap && overlap > 0 && bestCandidate && candId < bestCandidate)) {
        bestOverlap = overlap;
        bestCandidate = candId;
      }
    }

    if (bestCandidate) {
      recommendations.push({
        moduleId: mod.moduleId,
        candidateContributorId: bestCandidate,
        adjacentSharedModules: bestOverlap,
        reason: `Shares ${bestOverlap} adjacent module(s) with sole owner ${mod.topOwnerId}`,
      });
    }
  }

  return { modules, contributors, recommendations };
}

export function simulateContributorAttrition(
  edges: ContributionEdge[],
  removeContributors: string[],
): AttritionSimulationResult {
  const removedSet = new Set(removeContributors);
  const allModules = new Set<string>();
  const remainingByModule = new Map<string, Set<string>>();
  let totalWeight = 0;
  let remainingWeight = 0;

  for (const e of edges) {
    if (e.weight <= 0) continue;
    allModules.add(e.moduleId);
    totalWeight += e.weight;
    if (!remainingByModule.has(e.moduleId)) remainingByModule.set(e.moduleId, new Set());
    if (!removedSet.has(e.contributorId)) {
      remainingByModule.get(e.moduleId)!.add(e.contributorId);
      remainingWeight += e.weight;
    }
  }

  const orphanedModules: string[] = [];
  const singlePointOfFailureModules: string[] = [];

  for (const mod of [...allModules].sort()) {
    const count = remainingByModule.get(mod)?.size ?? 0;
    if (count === 0) orphanedModules.push(mod);
    else if (count === 1) singlePointOfFailureModules.push(mod);
  }

  return {
    removedContributors: [...removedSet].sort(),
    orphanedModules,
    singlePointOfFailureModules,
    remainingCoverageRatio: totalWeight > 0 ? Number((remainingWeight / totalWeight).toFixed(4)) : 1,
  };
}
