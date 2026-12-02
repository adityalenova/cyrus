import { describe, it, expect } from "vitest";
import { scheduleSprintCapacity, type SprintIssueTask, type ContributorCapacity } from "./model";

describe("sprint-capacity-scheduler/model", () => {
  it("schedules tasks respecting dependency DAG ordering, skills, and daily caps", () => {
    const tasks: SprintIssueTask[] = [
      { id: "t1", estimatedHours: 4, requiredSkills: ["ts"], priority: 10, blockedBy: [] },
      { id: "t2", estimatedHours: 3, requiredSkills: ["ts"], priority: 8, blockedBy: ["t1"] },
      { id: "t3", estimatedHours: 2, requiredSkills: ["rust"], priority: 9, blockedBy: [] },
    ];
    const contributors: ContributorCapacity[] = [
      { contributorId: "alice", skills: ["ts", "react"], dailyHours: [4, 4] },
      { contributorId: "bob", skills: ["rust"], dailyHours: [2, 2] },
    ];

    const res = scheduleSprintCapacity(tasks, contributors);
    expect(res.unscheduled).toEqual([]);
    expect(res.totalPriorityScheduled).toBe(27);
    expect(res.totalHoursScheduled).toBe(9);
    const t2Assign = res.assignments.find((a) => a.issueId === "t2")!;
    expect(t2Assign.dayIndex).toBe(1); // after t1 filled day 0
  });

  it("reports missing skills, insufficient capacity, and unmet dependencies", () => {
    const tasks: SprintIssueTask[] = [
      { id: "a", estimatedHours: 10, requiredSkills: ["go"], priority: 5, blockedBy: [] },
      { id: "b", estimatedHours: 2, requiredSkills: ["ts"], priority: 5, blockedBy: ["a"] },
      { id: "c", estimatedHours: 2, requiredSkills: ["python"], priority: 4, blockedBy: [] },
    ];
    const contributors: ContributorCapacity[] = [
      { contributorId: "alice", skills: ["ts", "go"], dailyHours: [3] },
    ];
    const res = scheduleSprintCapacity(tasks, contributors);
    expect(res.unscheduled.map((u) => u.reason)).toEqual([
      "insufficient_capacity",
      "unmet_dependency",
      "missing_skill",
    ]);
  });

  it("throws on dependency cycles", () => {
    const cyclic: SprintIssueTask[] = [
      { id: "x", estimatedHours: 1, requiredSkills: [], priority: 1, blockedBy: ["y"] },
      { id: "y", estimatedHours: 1, requiredSkills: [], priority: 1, blockedBy: ["x"] },
    ];
    expect(() => scheduleSprintCapacity(cyclic, [])).toThrow(/Dependency cycle/);
  });
});
