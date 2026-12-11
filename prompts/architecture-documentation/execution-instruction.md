# Architecture Documentation — Phase-by-Phase Execution Instructions

Read `prompts/architecture-documentation/MASTER-PROMPT.md` completely before starting. Treat `shreem` as the documentation root. Inspect `shreem-backend` as a sibling repository. All generated documentation must be written inside `shreem/docs/architecture/`. Do not modify either application's source code.

## Execution Rules

1. Execute only one phase at a time.
2. Begin with Phase 0: repository reconnaissance and current-state verification.
3. Do not generate all documentation files in one execution.
4. Before writing each document, inspect the relevant implementation thoroughly.
5. Follow actual execution paths and verify claims against source code.
6. Use the previously generated Interview Claim Verification Report as historical context, not as current implementation truth.
7. After completing each phase:
   - List the files inspected.
   - Explain the important implementation findings.
   - Identify architectural decisions and trade-offs.
   - List unresolved questions or unverified claims.
   - Update `PROGRESS.md`.
   - Identify the next phase and its dependencies.
8. Preserve completed documentation when moving between phases.
9. Do not modify application code, migrations, database state, or configuration.
10. Only modify the requested documentation files.

## Phase Control

Do not automatically proceed to the next phase.

After completing a phase, stop and wait for my review and explicit instruction to continue.

When I say `CONTINUE`, proceed to the next incomplete phase.

When I say `REVISE`, address my feedback in the current phase before proceeding.

When I say `AUDIT`, re-verify the completed documentation against the current source code.

## Master Document

`docs/architecture/Tech-arch.md` is the final integration document.

Create it after the detailed technical documents have been completed and verified, or maintain a clearly labelled preliminary version until final integration.

The final document must link to all detailed documents and accurately reflect the current implementation.

## First Action

Start with Phase 0 only.

Inspect both the frontend and sibling backend repositories, database migrations, RPCs, triggers, RLS policies, and integration tests.

Do not write the detailed learning documents yet.

Produce a verified implementation inventory and propose the execution plan for the remaining phases. Wait for my approval.
