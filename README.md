# Thinker · 沉思者

> **Write essays like mathematical proofs—in the plainest possible language.**  
> 剥离形式主义结构，直指逻辑论证的 AI-Native 思考工作台 · Bound to [Norm](https://norm.ntnl.io) · Hosted on Cloudflare Serverless.

**Live App:** [https://thinker.ntnl.io](https://thinker.ntnl.io) · **Identity:** [SOUL.md](SOUL.md)

## Six Proof Primitives (`thinker-markup/v2`)

Thinker discards traditional headings and decorative prose blocks in favor of six logical components with `Tab` / `Shift+Tab` proof indentation (`depth: 0 | 1 | 2`):

| Kind | 中文 | Role | Quick Prefix |
|---|---|---|---|
| `question` | 问题 | Proposition or problem to resolve | `? ` |
| `hypothesis` | 猜想 | Claim or conjecture to test | `! ` |
| `breakdown` | 拆解 | Split a claim into sub-cases or logical dimensions | `/ ` |
| `explanation` | 解释 | Causal mechanism, definition, or derivation step | `= ` |
| `evidence` | 证据 | Empirical data, primary source, or counterexample | `@ ` |
| `open` | 开放 | Unresolved question or boundary explicitly left open | `~ ` |

## Core Principles

- **Plain Language Only** — Zero ornate rhetoric, zero AI slop; both editor and Norm prompts optimize for spare, exact, plain reasoning.
- **Zero-Interruption Flow** — Canvas stays dead quiet while thinking; summon Norm strictly via shortcuts (`⌘K`, `⌘⇧R`, `⌘⇧D`, `⌘⇧S`, `⌘E`).
- **Isolated Research & MECE Deduction** — Live search via Norm (`POST /v1/web-search` with strict verbatim citation grounding), MECE deduction branches, parallel sparring dialogue, and proof-completeness audits stay strictly in the side workbench until picked.
- **Visible Human/AI Provenance & Style Calibration** — Tracks `human`, `ai_adopted`, and `human_edited_ai` per node, calibrates Norm from your rewrites, and exports clean Markdown in one click.

## Local Development

```bash
pnpm install
pnpm db:migrate:local
pnpm check
pnpm dev
```
