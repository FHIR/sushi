# Deferred dependency upgrades

As of December 19, 2026

SUSHI builds as CommonJS and supports Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`. CI tests Node 22 on Linux, Windows and macOS, and Node 24 and 26 on Linux.

| Package | Current | Target | What needs to change |
| --- | --- | --- | --- |
| `@types/html-minifier-terser` | 5.1.1 | 7.0.2 | Keep the types aligned with the synchronous runtime until the exporter migration. |
| `@types/node` | 22.20.8 | 26.6.12 | Keep types aligned with the primary CI version. Verify macOS tests on a newer Node version before switching. |
| `html-minifier-terser` | 5.1.1 | 7.2.0 | v6 introduced asynchronous minification. Migrate the synchronous export functions first. |
| `typescript` | 6.0.3 | 7.1.2 | TypeScript ESLint requires TypeScript below 6.1, ts-jest requires below 7 and jest-mock-extended supports through v6. |

## Other audit findings

The remaining glob and minimatch findings affect the copyfiles, temp and Jest dependency trees. npm offers no fix for copyfiles and suggests downgrading temp and Jest. Revisit when compatible fixes are available.
