import { describe, it, expect } from "vitest";
import {
  computeDeterministicBackoffMs,
  scheduleQuotaDispatch,
  type QuotaBudgetConfig,
  type QuotaBudgetState,
} from "./model";

describe("github-quota-budgeter/model", () => {
  const config: QuotaBudgetConfig = {
    primaryLimit: 5000,
    interactiveReserveFloor: 50,
    burstWindowMs: 10_000,
    maxRequestsPerBurstWindow: 3,
    maxConcurrent: 2,
    agingPromotionMs: 5_000,
    baseBackoffMs: 1_000,
    maxBackoffMs: 30_000,
  };

  it("prioritizes interactive requests and protects interactive reserve floor", () => {
    const state: QuotaBudgetState = {
      primaryRemaining: 50, // at reserve floor
      primaryResetAtMs: 100_000,
      inFlight: 0,
      recentRequestTimestampsMs: [],
      queue: [
        { id: "bg-1", tier: "background-sync", enqueuedAtMs: 1000, attempts: 0 },
        { id: "int-1", tier: "interactive", enqueuedAtMs: 2000, attempts: 0 },
      ],
    };

    const res = scheduleQuotaDispatch(state, config, 3000);
    expect(res.dispatched.map((r) => r.id)).toEqual(["int-1"]);
    expect(res.nextState.queue.map((r) => r.id)).toEqual(["bg-1"]);
  });

  it("prevents starvation via age-based priority promotion", () => {
    const state: QuotaBudgetState = {
      primaryRemaining: 1000,
      primaryResetAtMs: 100_000,
      inFlight: 0,
      recentRequestTimestampsMs: [],
      queue: [
        { id: "old-bg", tier: "background-sync", enqueuedAtMs: 0, attempts: 0 }, // +2000 age boost at t=20_000
        { id: "new-enr", tier: "enrichment", enqueuedAtMs: 19_000, attempts: 0 },
      ],
    };
    const res = scheduleQuotaDispatch(state, { ...config, maxConcurrent: 1 }, 20_000);
    expect(res.dispatched[0].id).toBe("old-bg");
  });

  it("enforces sliding-window burst limits and deterministic seeded backoff", () => {
    const b1 = computeDeterministicBackoffMs(2, 1000, 30_000, 42);
    const b2 = computeDeterministicBackoffMs(2, 1000, 30_000, 42);
    expect(b1).toBe(b2);
    expect(b1).toBeGreaterThanOrEqual(1500);
    expect(b1).toBeLessThanOrEqual(2500);

    const state: QuotaBudgetState = {
      primaryRemaining: 1000,
      primaryResetAtMs: 100_000,
      inFlight: 0,
      recentRequestTimestampsMs: [9000, 9500, 9800], // burst window full
      queue: [{ id: "int-1", tier: "interactive", enqueuedAtMs: 9900, attempts: 0 }],
    };
    const res = scheduleQuotaDispatch(state, config, 10_000);
    expect(res.dispatched).toEqual([]);
    expect(res.deferredReason).toBe("burst_limit");
  });
});
