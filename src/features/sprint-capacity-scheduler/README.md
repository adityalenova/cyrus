# sprint-capacity-scheduler

Constraint-based sprint and hackathon capacity scheduler with DAG cycle detection, skill matching, and bottleneck diagnostics.

## Exports

- `topologicalOrderIssues`
- `scheduleSprintCapacity`

## Testing

```bash
npx vitest run src/features/sprint-capacity-scheduler/model.test.ts
```
