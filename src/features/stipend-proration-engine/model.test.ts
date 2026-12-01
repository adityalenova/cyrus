import { describe, it, expect } from "vitest";
import { roundHalfEven, calculateStipendProration, type StipendPlan, type MilestonePhase } from "./model";

describe("stipend-proration-engine/model", () => {
  it("applies banker's rounding (round half to even)", () => {
    expect(roundHalfEven(2.5)).toBe(2);
    expect(roundHalfEven(3.5)).toBe(4);
    expect(roundHalfEven(-2.5)).toBe(-2);
    expect(roundHalfEven(2.51)).toBe(3);
  });

  it("computes PPP, mid-phase proration, deferred holdbacks, and balanced ledger", () => {
    const plan: StipendPlan = {
      grantId: "nsoc-2026-01",
      baseGrantMinor: 300_000, // $3,000.00
      baseCurrency: "USD",
      pppMultiplier: 0.8, // $2,400.00
      targetCurrency: "INR",
      fxRateToTarget: 83.5,
      holdbackBps: 2500, // 25%
    };
    const phases: MilestonePhase[] = [
      { phaseId: "p1", weightBps: 4000, startEpochDay: 1, endEpochDay: 30, outcome: "pass" },
      { phaseId: "p2", weightBps: 6000, startEpochDay: 31, endEpochDay: 60, activeDays: 15, outcome: "deferred" },
    ];

    const res = calculateStipendProration(plan, phases);
    expect(res.adjustedGrantBaseMinor).toBe(240_000);
    expect(res.phases[0].payableBaseMinor).toBe(96_000);
    // p2 cap = 144_000, prorated 15/30 = 72_000, 25% holdback = 18_000, payable = 54_000
    expect(res.phases[1].holdbackBaseMinor).toBe(18_000);
    expect(res.phases[1].payableBaseMinor).toBe(54_000);
    expect(res.balanced).toBe(true);
  });

  it("forfeits failed phases while keeping ledger balanced", () => {
    const plan: StipendPlan = {
      grantId: "gsoc-2026-02",
      baseGrantMinor: 100_000,
      baseCurrency: "USD",
      pppMultiplier: 1,
      targetCurrency: "EUR",
      fxRateToTarget: 0.92,
    };
    const res = calculateStipendProration(plan, [
      { phaseId: "final", weightBps: 10_000, startEpochDay: 1, endEpochDay: 10, outcome: "fail" },
    ]);
    expect(res.totalPayableBaseMinor).toBe(0);
    expect(res.balanced).toBe(true);
  });

  it("rejects phase weights exceeding 10,000 bps", () => {
    const plan: StipendPlan = {
      grantId: "bad",
      baseGrantMinor: 10_000,
      baseCurrency: "USD",
      pppMultiplier: 1,
      targetCurrency: "USD",
      fxRateToTarget: 1,
    };
    expect(() =>
      calculateStipendProration(plan, [
        { phaseId: "a", weightBps: 6000, startEpochDay: 1, endEpochDay: 10, outcome: "pass" },
        { phaseId: "b", weightBps: 5000, startEpochDay: 11, endEpochDay: 20, outcome: "pass" },
      ]),
    ).toThrow();
  });
});
