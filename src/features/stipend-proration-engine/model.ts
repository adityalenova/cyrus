/* ══ stipend-proration-engine/model.ts — deterministic stipend proration & ledger engine ══ */

export type EvalOutcome = "pass" | "fail" | "deferred";

export interface MilestonePhase {
  phaseId: string;
  weightBps: number; // basis points out of 10_000
  startEpochDay: number;
  endEpochDay: number; // inclusive
  activeDays?: number; // override for mid-phase withdrawal/extension
  outcome: EvalOutcome;
}

export interface StipendPlan {
  grantId: string;
  baseGrantMinor: number; // in baseCurrency minor units (e.g. cents)
  baseCurrency: string;
  pppMultiplier: number; // e.g. 0.5 .. 1.5
  targetCurrency: string;
  fxRateToTarget: number; // 1 base unit = fxRateToTarget target units
  holdbackBps?: number; // optional holdback for deferred eval (e.g. 2000 = 20%)
}

export interface LedgerEntry {
  grantId: string;
  phaseId: string;
  account: "grant_pool" | "contributor_payable" | "holdback_reserve" | "forfeited_pool";
  direction: "debit" | "credit";
  currency: string;
  amountMinor: number;
}

export interface PhasePayoutBreakdown {
  phaseId: string;
  outcome: EvalOutcome;
  totalDays: number;
  activeDays: number;
  payableBaseMinor: number;
  holdbackBaseMinor: number;
  payableTargetMinor: number;
}

export interface StipendProrationResult {
  adjustedGrantBaseMinor: number;
  totalPayableBaseMinor: number;
  totalHoldbackBaseMinor: number;
  totalPayableTargetMinor: number;
  phases: PhasePayoutBreakdown[];
  ledger: LedgerEntry[];
  balanced: boolean;
}

/**
 * Banker's rounding (round half to even) to integer minor units.
 */
export function roundHalfEven(value: number): number {
  if (!Number.isFinite(value)) throw new Error("Invalid numeric value for rounding");
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  const floor = Math.floor(abs);
  const frac = abs - floor;
  const eps = 1e-9;

  if (Math.abs(frac - 0.5) < eps) {
    return sign * (floor % 2 === 0 ? floor : floor + 1);
  }
  return sign * Math.round(abs);
}

export function calculateStipendProration(
  plan: StipendPlan,
  phases: MilestonePhase[],
): StipendProrationResult {
  if (plan.baseGrantMinor < 0) throw new Error("baseGrantMinor must be non-negative");
  if (plan.pppMultiplier <= 0) throw new Error("pppMultiplier must be positive");
  if (plan.fxRateToTarget <= 0) throw new Error("fxRateToTarget must be positive");

  const totalWeight = phases.reduce((s, p) => s + p.weightBps, 0);
  if (totalWeight > 10_000) {
    throw new Error(`Phase weights (${totalWeight} bps) exceed 10,000 bps`);
  }

  const holdbackBps = Math.max(0, Math.min(10_000, plan.holdbackBps ?? 2000));
  const adjustedGrantBaseMinor = roundHalfEven(plan.baseGrantMinor * plan.pppMultiplier);

  const phaseResults: PhasePayoutBreakdown[] = [];
  const ledger: LedgerEntry[] = [];

  let totalPayableBaseMinor = 0;
  let totalHoldbackBaseMinor = 0;
  let totalPayableTargetMinor = 0;

  for (const phase of phases) {
    const totalDays = Math.max(1, phase.endEpochDay - phase.startEpochDay + 1);
    const activeDays = Math.max(0, Math.min(totalDays, phase.activeDays ?? totalDays));

    const phaseCapBase = roundHalfEven((adjustedGrantBaseMinor * phase.weightBps) / 10_000);
    const proratedBase = roundHalfEven((phaseCapBase * activeDays) / totalDays);

    let payableBase = 0;
    let holdbackBase = 0;
    let forfeitedBase = 0;

    if (phase.outcome === "pass") {
      payableBase = proratedBase;
      forfeitedBase = phaseCapBase - proratedBase;
    } else if (phase.outcome === "deferred") {
      holdbackBase = roundHalfEven((proratedBase * holdbackBps) / 10_000);
      payableBase = proratedBase - holdbackBase;
      forfeitedBase = phaseCapBase - proratedBase;
    } else {
      forfeitedBase = phaseCapBase;
    }

    const payableTarget = roundHalfEven(payableBase * plan.fxRateToTarget);

    totalPayableBaseMinor += payableBase;
    totalHoldbackBaseMinor += holdbackBase;
    totalPayableTargetMinor += payableTarget;

    phaseResults.push({
      phaseId: phase.phaseId,
      outcome: phase.outcome,
      totalDays,
      activeDays,
      payableBaseMinor: payableBase,
      holdbackBaseMinor: holdbackBase,
      payableTargetMinor: payableTarget,
    });

    if (phaseCapBase > 0) {
      ledger.push({
        grantId: plan.grantId,
        phaseId: phase.phaseId,
        account: "grant_pool",
        direction: "debit",
        currency: plan.baseCurrency,
        amountMinor: phaseCapBase,
      });
    }
    if (payableBase > 0) {
      ledger.push({
        grantId: plan.grantId,
        phaseId: phase.phaseId,
        account: "contributor_payable",
        direction: "credit",
        currency: plan.baseCurrency,
        amountMinor: payableBase,
      });
    }
    if (holdbackBase > 0) {
      ledger.push({
        grantId: plan.grantId,
        phaseId: phase.phaseId,
        account: "holdback_reserve",
        direction: "credit",
        currency: plan.baseCurrency,
        amountMinor: holdbackBase,
      });
    }
    if (forfeitedBase > 0) {
      ledger.push({
        grantId: plan.grantId,
        phaseId: phase.phaseId,
        account: "forfeited_pool",
        direction: "credit",
        currency: plan.baseCurrency,
        amountMinor: forfeitedBase,
      });
    }
  }

  const debits = ledger.filter((e) => e.direction === "debit").reduce((s, e) => s + e.amountMinor, 0);
  const credits = ledger.filter((e) => e.direction === "credit").reduce((s, e) => s + e.amountMinor, 0);

  return {
    adjustedGrantBaseMinor,
    totalPayableBaseMinor,
    totalHoldbackBaseMinor,
    totalPayableTargetMinor,
    phases: phaseResults,
    ledger,
    balanced: debits === credits && totalPayableBaseMinor + totalHoldbackBaseMinor <= adjustedGrantBaseMinor,
  };
}
