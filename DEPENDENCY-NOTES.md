# Deferred dependency upgrades

As of December 19, 2026

SUSHI builds as CommonJS and supports Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`. CI tests Node 22 on Linux, Windows and macOS, and Node 24 and 26 on Linux.

| Package | Current | Target | What needs to change |
| --- | --- | --- | --- |
| `@types/node` | 22.20.8 | 26.6.12 | Keep types aligned with the primary CI version. Verify macOS tests on a newer Node version before switching. |
| `typescript` | 6.0.3 | 7.1.2 | TypeScript ESLint requires TypeScript below 6.1, ts-jest requires below 7 and jest-mock-extended supports through v6. |

## Temporary npm overrides

Jest 30.5.2 uses glob 13 in `@jest/reporters`, `jest-config` and `jest-runtime`. The coverage dependency `test-exclude` 7.0.2 uses glob 10 and minimatch 10. Overrides pin glob 15.0.9 and minimatch 11.0.19 for those consumers to address npm advisories. Remove each override when its consumer accepts a patched version. Verify with `npm audit` and `npm run check` with coverage enabled.
