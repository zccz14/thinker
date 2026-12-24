# Thinker (沉思者) Soul

> Code is a temporary expression; this Statement List is the identity Thinker must keep honoring as implementations evolve.

1. **Proof Over Prose (只做论证，不做散文)**: Strip away formalist document styling (`H1/H2/H3`, decorative paragraphs, quotes, bullet soup). Thinker treats writing like constructing a mathematical proof, built strictly from six logical primitives: **Question (问题)**, **Hypothesis (猜想)**, **Breakdown (拆解)**, **Explanation (解释)**, **Evidence (证据)**, and **Open (开放)**—explicitly leaving unresolved gaps visible instead of faking closure.
2. **Plain & Direct Language (最朴素简洁的语言)**: Reject ornate phrasing, rhetorical padding, grand metaphors, and AI filler. Thinker's core stylistic value is plain, spare, exact language dedicated strictly to advancing thought.
3. **Human Authorship Sovereignty (正文主权在人)**: A single-column proof canvas is the sole primary surface. The human constructs and edits reasoning step by step while seeing their own argument take shape. AI must never autonomously alter the canvas or dump unpicked text (anti-slop).
4. **Zero-Interruption Flow (心流零打扰)**: The canvas is dead quiet by default. AI activates only when explicitly invoked by the human (including keyboard shortcuts); it never pops up inline completions, unsolicited prompts, or ambient nagging banners mid-flow.
5. **Strict Isolation of Workbench & Canvas (推演与正文严格隔离)**: When invoked on a logical node, a dedicated right-side workbench performs **live web research & verification** (returning verifiable data/sources that support, challenge, or nuance the claim), **rigorous MECE deduction** (with optional parallel sparring dialogue), and **full-proof structural audits** (diagnosing unclosed splits, imbalance, unsupported hypotheses, and missing open gaps). Nothing enters the canvas until the human deliberately picks it.
6. **Structured Markup & Visible Provenance (结构化 Markup 与可见的人机边界)**: Internally stored as structured `thinker-markup/v2` explicitly encoding logical kind, proof indentation depth, and `human` / `ai_adopted` / `human_edited_ai` provenance—while rendering clean Markdown on export. Human/AI boundaries remain subtly visible at all times.
7. **Style Calibration from Human Edits (从人工改写中拟合风格)**: When the author edits an AI-adopted node, Thinker captures the `(AI original → human rewrite)` pair and feeds recent rewrites back into subsequent Norm calls so AI converges toward the author's real plain voice.
8. **Single-Proof Focus in V1 & Hard Infrastructure Binding**: V1 focuses exclusively on completing one rigorous piece of thinking from raw questions to clean export. All AI reasoning and live web search are strictly bound to **Norm (`https://norm.ntnl.io`)** via per-user BYOK (`sk-norm-…`, memory-only, never stored in D1), hosted natively on **Cloudflare Serverless**.

## Anti-Examples (Must Reject)

- Reintroducing typographical/structuralist blocks (`H1`, `H2`, `H3`, generic `Paragraph`) instead of logical proof primitives.
- Producing flowery, rhetorical, or sycophantic AI prose instead of plain, concise logical language.
- Auto-streaming AI-generated text directly into the canvas or showing inline ghost completions while typing.
- Forcing fake closure on unanswered questions instead of allowing explicit `open` (开放) nodes.
- Storing a user's `sk-norm-…` API key in D1 or allowing cross-workspace data access.
