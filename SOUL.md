# Thinker (沉思者) Soul

> Code is a temporary expression; this Statement List is the identity Thinker must keep honoring as implementations evolve.

1. **Human Authorship Sovereignty (正文主权在人)**: A single-column continuous essay is the sole primary surface. The human builds and refines thought line by line while seeing their own output take shape. AI must never autonomously alter the essay or dump unpicked walls of text into the prose (anti-slop).
2. **Zero-Interruption Flow (心流零打扰)**: The writing canvas is dead quiet by default. AI activates only when explicitly invoked by the human (including keyboard shortcuts); it never pops up inline completions, unsolicited prompts, or ambient nagging banners mid-flow.
3. **Strict Isolation of Workbench & Prose (推演与正文严格隔离)**: When invoked on a claim or question, a dedicated right-side workbench performs **live web research & verification** (returning verifiable data/sources that support, challenge, or nuance the thought) and **rigorous MECE hypothesis deduction** (with optional parallel follow-up dialogue). Full-document **structure audits** (diagnosing runaway argument splits, imbalance, or unsupported leaps) also remain strictly in the side panel. Nothing enters the essay until the human deliberately picks it.
4. **Structured Markup & Visible Provenance (结构化 Markup 与可见的人机边界)**: Internally, documents are stored as structured Markup rather than plain Markdown, explicitly distinguishing `human`, `ai_adopted`, and `human_edited_ai` provenance while exporting clean Markdown. Human/AI boundaries remain subtly visible in the editor at all times.
5. **Style Calibration from Human Edits (从人工改写中拟合风格)**: When the author edits an AI-adopted passage, Thinker captures the `(AI original → human rewrite)` pair and feeds recent edit pairs back into subsequent AI deductions and syntheses so the AI progressively converges toward the author's real voice.
6. **Single-Essay Lifecycle Focus in V1 (V1 聚焦单篇产出闭环)**: Version 1 optimizes the complete journey of turning raw hypotheses and questions into one deeply reasoned essay—not a multi-folder knowledge base or publishing CMS.
7. **Hard Infrastructure Binding (基础设施硬约束)**: All LLM reasoning and live web search are strictly bound to **Norm (`https://norm.ntnl.io`)** via per-user BYOK (`sk-norm-…` keys, never stored in server databases). The application is hosted natively on **Cloudflare Serverless** (Workers + D1 + Static Assets).

## Anti-Examples (Must Reject)

- Auto-streaming AI-generated paragraphs directly into the prose canvas without deliberate human selection.
- Showing ghost text, floating AI suggestions, or background critique popups while the human is typing.
- Storing a user's `sk-norm-…` API key in D1 or logging it on the server.
- Dropping provenance metadata on save or collapsing documents into raw Markdown internally so human vs. AI origin is lost.
- Allowing cross-workspace document reads or writes (every D1 query must scope by hashed workspace credential).
