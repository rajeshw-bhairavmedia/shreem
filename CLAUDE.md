## Architecture (Frontend-Only Repo)

- This repository (`shreem`) owns the React/Vite storefront & admin SPA plus `supabase/migrations/`.
- The backend API lives in the sibling `shreem-backend` repository (standalone containerized Hono service). All browser API calls go through `src/lib/api.ts` using `VITE_API_BASE_URL` and `Authorization: Bearer <Supabase JWT>`.
- Checkout pricing rules live in `shreem-backend` (`GET /api/config/pricing`) and are read via `src/lib/pricing.ts` (`live` -> `sessionStorage` -> `estimated` display-only fallback).
- Local full-stack dev runs from the external `../shreem-workspace` folder (`docker compose up`).
- Legacy `api/` stays untouched during Phase B as a rollback path and is deleted in Phase C after production cutover stabilizes.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
