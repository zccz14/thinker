# Thinker · 沉思者

> **Humans write the prose; AI researches, challenges, and deduces beside you.**  
> 沉淀人类深度思考的 AI-Native 写作工作台 · Bound to [Norm](https://norm.ntnl.io) · Hosted on Cloudflare Serverless.

**Live App:** [https://thinker.ntnl.io](https://thinker.ntnl.io) · **Identity:** [SOUL.md](SOUL.md)

## Why Thinker?

Most AI writing tools collapse generation into the prose editor and produce fluent slop. Thinker enforces four deliberate boundaries:

1. **Human Authorship Sovereignty** — A single-column essay canvas is the only primary surface. AI never writes directly into your prose.
2. **Zero-Interruption Flow** — The canvas stays dead quiet while you think. AI wakes up strictly on manual invocation (`⌘K`, `⌘⇧R`, `⌘⇧D`, `⌘⇧S`).
3. **Isolated Research & MECE Deduction Workbench** — Live web verification via Norm (`/v1/web-search` + grounded citation verification), rigorous MECE hypothesis deduction, parallel Socratic dialogue, and full-essay structure audits all live outside the prose until you deliberately pick a passage.
4. **Structured Markup & Style Calibration** — Internally stored as `thinker-markup/v1` (explicitly tracking `human`, `ai_adopted`, and `human_edited_ai` provenance) while exporting clean Markdown. Rewriting an AI-adopted passage captures `(AI draft → your rewrite)` pairs to calibrate future Norm generations to your real voice.

## Architecture

- **Edge Runtime:** Single Cloudflare Worker (`Hono` + Workers Static Assets + D1)
- **AI & Live Search:** Strictly bound to **Norm (`https://norm.ntnl.io`)** via per-user BYOK (`sk-norm-...` stored only in browser `localStorage`, forwarded per request in memory, never persisted in D1)
- **Frontend:** TypeScript + React 19 + Vite 8 + Tailwind v4 + `@zccz14/ux` monochrome theme + ZH/EN i18n

## Local Development

```bash
pnpm install
pnpm db:migrate:local
pnpm check          # typecheck + vitest + cf build
pnpm dev            # local Cloudflare Worker + Vite dev server
```
