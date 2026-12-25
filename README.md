# Thinker (沉思者)

AI-native thinking studio built for rigorous reasoning—both bottom-up **induction** and top-down **deduction**—not prose generation. Hosted natively on **Cloudflare Serverless** (Workers + D1 + Static Assets) and strictly bound to **Norm** (`https://norm.ntnl.io`) via BYOK.

See [`SOUL.md`](./SOUL.md) for the non-negotiable product boundary.

## Three First-Principles Atoms (`thinker-markup/v3`)

Thinker strips away formalist document blocks (`H1/H2/H3`, decorative paragraphs, quotes) and models every thought strictly with **3 universal atoms** (`depth: 0 | 1 | 2`):

| Kind | 中文 | Role | Quick prefix |
| --- | --- | --- | --- |
| `fact` | 事实 | Observation, sample, data, primary case, or cited counterexample | `@ ` |
| `claim` | 判断 | Induced pattern, hypothesis, causal mechanism, or sub-argument | `! ` |
| `question` | 问题 | Confusion, contradiction, or unresolved open problem | `? ` |

- **Bottom-Up Induction**: Stack raw `fact` nodes, check 2+ facts on the canvas, and click **Induce** (`POST /api/ai/induce`) to distill candidate `claim`s,scope boundaries, and sample blind spots.
- **Top-Down Deduction & Verification**: Focus any `question` to generate orthogonal candidate `claim`s (`POST /api/ai/deduce`), or focus any `claim` to run live web research (`POST /api/ai/research`) via Norm and multi-select grounded `fact` cards with real citations.
- **Zero-Loss Legacy Compatibility**: Stored `thinker-markup/v1` and `thinker-markup/v2` documents in D1 upgrade seamlessly to `v3` on read.
- **Plain Language Value**: Reject ornate phrasing and AI filler—write and reason in the simplest, most direct language.

## Architecture

- **Frontend (`web/`)**: React + TypeScript + Vite + Tailwind CSS v4 + monochrome shadcn-style primitives (`@tanstack/react-query`, flat bilingual `zh`/`en` i18n, `EditorSession` single-flight CAS persistence).
- **Backend (`src/`)**: Hono on Cloudflare Workers + D1 (`documents`, `workbench_entries`, `style_samples`), strict workspace isolation via `SHA-256(workspaceToken)`, Norm OpenAI Responses API (`/v1/responses`) client, and BYOK `sk-norm-…` memory-only by default (never persisted in D1).
- **Quality & Contract Gate**: `sutra check` (100% source coverage), `vitest` with real `node:sqlite`, `tsc --noEmit`, `vite build`, and GitHub Actions CI/CD auto-deploy to `https://thinker.ntnl.io`.

## Local Development

```bash
pnpm install
pnpm db:migrate:local
pnpm dev
```

## Verification

```bash
sutra check
pnpm typecheck
pnpm test
pnpm build
pnpm attest
```
