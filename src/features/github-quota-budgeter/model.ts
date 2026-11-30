/* ══ github-quota-budgeter/model.ts — deterministic GitHub API quota & priority scheduler ══ */

export type RequestPriorityTier = "interactive" | "enrichment" | "background-sync";

export interface QueuedApiRequest {
  id: string;
  tier: RequestPriorityTier;
  enqueuedAtMs: number;
  attempts: number;
  notBeforeMs?: number;
}

export interface QuotaBudgetConfig {
  primaryLimit: number; // e.g. 5000
  interactiveReserveFloor: number; // e.g. 200 reserved for interactive
  burstWindowMs: number; // e.g. 60_000
  maxRequestsPerBurstWindow: number; // e.g. 100
  maxConcurrent: number; // e.g. 10
  agingPromotionMs: number; // age after which lower tier gets promoted
  baseBackoffMs: number; // e.g. 1000
  maxBackoffMs: number; // e.g. 60_000
}

export interface QuotaBudgetState {
  primaryRemaining: number;
  primaryResetAtMs: number;
  inFlight: number;
  recentRequestTimestampsMs: number[];
  queue: QueuedApiRequest[];
}

export interface DispatchDecision {
  dispatched: QueuedApiRequest[];
  deferredReason: "none" | "primary_exhausted" | "interactive_reserve_only" | "burst_limit" | "concurrency_limit";
  nextState: QuotaBudgetState;
}

const TIER_RANK: Record<RequestPriorityTier, number> = {
  interactive: 3,
  enrichment: 2,
  "background-sync": 1,
};

export function effectivePriorityScore(
  req: QueuedApiRequest,
  nowMs: number,
  agingPromotionMs: number,
): number {
  const base = TIER_RANK[req.tier] * 1000;
  const age = Math.max(0, nowMs - req.enqueuedAtMs);
  const ageBoost = agingPromotionMs > 0 ? Math.floor(age / agingPromotionMs) * 500 : 0;
  return base + ageBoost;
}

/**
 * Deterministic seeded exponential backoff with jitter in [0.75, 1.25].
 */
export function computeDeterministicBackoffMs(
  attempt: number,
  baseBackoffMs: number,
  maxBackoffMs: number,
  seed: number,
): number {
  const exp = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, Math.max(0, attempt - 1)));
  // xorshift32 deterministic PRNG
  let x = (seed ^ (attempt * 0x9e3779b9)) >>> 0;
  if (x === 0) x = 1;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  const unit = (x >>> 0) / 0xffffffff; // 0..1
  const jitterFactor = 0.75 + unit * 0.5;
  return Math.min(maxBackoffMs, Math.round(exp * jitterFactor));
}

export function scheduleQuotaDispatch(
  state: QuotaBudgetState,
  config: QuotaBudgetConfig,
  nowMs: number,
): DispatchDecision {
  let primaryRemaining = state.primaryRemaining;
  let primaryResetAtMs = state.primaryResetAtMs;
  if (nowMs >= primaryResetAtMs) {
    primaryRemaining = config.primaryLimit;
    primaryResetAtMs = nowMs + 3_600_000;
  }

  const windowStart = nowMs - config.burstWindowMs;
  const recent = state.recentRequestTimestampsMs.filter((t) => t > windowStart);

  const eligible = state.queue
    .filter((r) => (r.notBeforeMs ?? 0) <= nowMs)
    .sort((a, b) => {
      const pa = effectivePriorityScore(a, nowMs, config.agingPromotionMs);
      const pb = effectivePriorityScore(b, nowMs, config.agingPromotionMs);
      if (pb !== pa) return pb - pa;
      if (a.enqueuedAtMs !== b.enqueuedAtMs) return a.enqueuedAtMs - b.enqueuedAtMs;
      return a.id.localeCompare(b.id);
    });

  const dispatched: QueuedApiRequest[] = [];
  const dispatchedIds = new Set<string>();
  let inFlight = state.inFlight;
  let deferredReason: DispatchDecision["deferredReason"] = "none";

  for (const req of eligible) {
    if (inFlight >= config.maxConcurrent) {
      deferredReason = "concurrency_limit";
      break;
    }
    if (recent.length >= config.maxRequestsPerBurstWindow) {
      deferredReason = "burst_limit";
      break;
    }
    if (primaryRemaining <= 0) {
      deferredReason = "primary_exhausted";
      break;
    }
    if (req.tier !== "interactive" && primaryRemaining <= config.interactiveReserveFloor) {
      deferredReason = "interactive_reserve_only";
      continue;
    }

    dispatched.push(req);
    dispatchedIds.add(req.id);
    primaryRemaining -= 1;
    inFlight += 1;
    recent.push(nowMs);
  }

  return {
    dispatched,
    deferredReason,
    nextState: {
      primaryRemaining,
      primaryResetAtMs,
      inFlight,
      recentRequestTimestampsMs: recent,
      queue: state.queue.filter((r) => !dispatchedIds.has(r.id)),
    },
  };
}
