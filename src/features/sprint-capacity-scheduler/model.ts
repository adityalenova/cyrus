/* ══ sprint-capacity-scheduler/model.ts — constraint-based sprint & hackathon scheduler ══ */

export interface SprintIssueTask {
  id: string;
  estimatedHours: number;
  requiredSkills: string[];
  priority: number; // higher = more important
  blockedBy: string[];
}

export interface ContributorCapacity {
  contributorId: string;
  skills: string[];
  dailyHours: number[]; // e.g. [4, 4, 2] for a 3-day sprint
}

export interface ScheduledAssignment {
  issueId: string;
  contributorId: string;
  dayIndex: number;
  hoursAllocated: number;
}

export interface UnscheduledReason {
  issueId: string;
  reason: "missing_skill" | "insufficient_capacity" | "unmet_dependency";
  details: string;
}

export interface SprintScheduleResult {
  assignments: ScheduledAssignment[];
  unscheduled: UnscheduledReason[];
  totalPriorityScheduled: number;
  totalHoursScheduled: number;
}

/**
 * Kahn's topological sort with priority-first tie-breaking. Throws on dependency cycles.
 */
export function topologicalOrderIssues(tasks: SprintIssueTask[]): SprintIssueTask[] {
  const byId = new Map<string, SprintIssueTask>();
  for (const t of tasks) byId.set(t.id, t);

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const t of tasks) {
    inDegree.set(t.id, 0);
    dependents.set(t.id, []);
  }

  for (const t of tasks) {
    for (const dep of t.blockedBy) {
      if (!byId.has(dep)) continue;
      inDegree.set(t.id, (inDegree.get(t.id) ?? 0) + 1);
      dependents.get(dep)!.push(t.id);
    }
  }

  const ready: SprintIssueTask[] = tasks.filter((t) => (inDegree.get(t.id) ?? 0) === 0);
  const ordered: SprintIssueTask[] = [];

  while (ready.length > 0) {
    ready.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
    const curr = ready.shift()!;
    ordered.push(curr);

    for (const nxtId of dependents.get(curr.id) ?? []) {
      const deg = (inDegree.get(nxtId) ?? 0) - 1;
      inDegree.set(nxtId, deg);
      if (deg === 0) ready.push(byId.get(nxtId)!);
    }
  }

  if (ordered.length !== tasks.length) {
    throw new Error("Dependency cycle detected in sprint issues");
  }
  return ordered;
}

export function scheduleSprintCapacity(
  tasks: SprintIssueTask[],
  contributors: ContributorCapacity[],
): SprintScheduleResult {
  const ordered = topologicalOrderIssues(tasks);
  const normContributors = contributors.map((c) => ({
    contributorId: c.contributorId,
    skills: new Set(c.skills.map((s) => s.trim().toLowerCase())),
    remaining: c.dailyHours.map((h) => Math.max(0, h)),
  }));

  const completedDay = new Map<string, number>(); // issueId -> dayIndex finished
  const assignments: ScheduledAssignment[] = [];
  const unscheduled: UnscheduledReason[] = [];

  for (const task of ordered) {
    const reqSkills = task.requiredSkills.map((s) => s.trim().toLowerCase()).filter(Boolean);

    // Check upstream dependencies
    let earliestDay = 0;
    let blockedByMissing: string | null = null;
    for (const dep of task.blockedBy) {
      if (!completedDay.has(dep)) {
        blockedByMissing = dep;
        break;
      }
      earliestDay = Math.max(earliestDay, completedDay.get(dep)!);
    }

    if (blockedByMissing) {
      unscheduled.push({
        issueId: task.id,
        reason: "unmet_dependency",
        details: `Upstream dependency '${blockedByMissing}' could not be scheduled`,
      });
      continue;
    }

    const skilled = normContributors.filter((c) => reqSkills.every((s) => c.skills.has(s)));
    if (skilled.length === 0) {
      unscheduled.push({
        issueId: task.id,
        reason: "missing_skill",
        details: `No contributor has required skills: ${reqSkills.join(", ")}`,
      });
      continue;
    }

    // Find earliest day >= earliestDay with a single contributor slot that fits estimatedHours
    // (or split across consecutive days for that contributor if needed)
    let bestContrib: (typeof normContributors)[number] | null = null;
    let bestFinishDay = Infinity;

    for (const c of skilled.sort((a, b) => a.contributorId.localeCompare(b.contributorId))) {
      let needed = task.estimatedHours;
      let finishDay = -1;
      for (let d = earliestDay; d < c.remaining.length; d++) {
        if (c.remaining[d] > 0) {
          needed -= c.remaining[d];
          if (needed <= 1e-9) {
            finishDay = d;
            break;
          }
        }
      }
      if (finishDay !== -1 && finishDay < bestFinishDay) {
        bestFinishDay = finishDay;
        bestContrib = c;
      }
    }

    if (!bestContrib) {
      unscheduled.push({
        issueId: task.id,
        reason: "insufficient_capacity",
        details: `Not enough remaining contributor hours (${task.estimatedHours}h needed)`,
      });
      continue;
    }

    let remainingNeed = task.estimatedHours;
    for (let d = earliestDay; d < bestContrib.remaining.length && remainingNeed > 1e-9; d++) {
      const avail = bestContrib.remaining[d];
      if (avail <= 0) continue;
      const alloc = Math.min(avail, remainingNeed);
      bestContrib.remaining[d] -= alloc;
      remainingNeed -= alloc;
      assignments.push({
        issueId: task.id,
        contributorId: bestContrib.contributorId,
        dayIndex: d,
        hoursAllocated: alloc,
      });
    }
    completedDay.set(task.id, bestFinishDay);
  }

  const scheduledIds = new Set(assignments.map((a) => a.issueId));
  const totalPriorityScheduled = tasks
    .filter((t) => scheduledIds.has(t.id))
    .reduce((s, t) => s + t.priority, 0);
  const totalHoursScheduled = assignments.reduce((s, a) => s + a.hoursAllocated, 0);

  return {
    assignments,
    unscheduled,
    totalPriorityScheduled,
    totalHoursScheduled,
  };
}
