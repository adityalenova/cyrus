# sbom-risk-propagator

Deterministic transitive SBOM vulnerability and copyleft license-risk propagation engine.

## Exports

- `classifyLicense`
- `findStronglyConnectedComponents`
- `propagateSbomRisk`

## Testing

```bash
npx vitest run src/features/sbom-risk-propagator/model.test.ts
```
