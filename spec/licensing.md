# spec/licensing.md — Licensing & Legal Posture (governs SPEC §6; management workstream)

## bolt.diy (MIT)

Free for all uses including commercial. Obligations: retain the MIT license text and copyright notices for inherited code (keep upstream `LICENSE`; our additions may carry our own headers). `FORK_BASE.md` records provenance. Done by construction — no ongoing action.

## WebContainers (proprietary — StackBlitz) — ACTIVE licence terms (2026-12-11)

- **Status:** licensed for production. On 2026-12-11 the owner reversed the 2026-07-31 "priced out" decision (SPEC §8 decision 9, §A.2): StackBlitz funding comes with using its commercial WebContainers. The licence binds per RUNTIME, not per product — it covers the `webcontainer` image (`VITE_SANDBOX_PROVIDER=webcontainer`); the default Nodepod image serves no WebContainers and needs nothing from StackBlitz.
- **Client ID and Allowed sites:** the image is built with `VITE_WEBCONTAINER_CLIENT_ID` (public by design, rides in the headless iframe URL) and every origin that serves it is listed in StackBlitz's API console "Allowed sites". When the ID is set, `auth.init` runs before every boot and a refusal is a named boot failure.
- **How sessions are counted (SPEC §8 decision 9, D5):** one `webcontainer_sessions` row (`user_id`, `project_id`, `booted_at`) the first time a project opens in a WebContainer boot; opening another project in the same tab is another session, because a boot serves one project at a time. Recorded server-side behind the verified-user wall, fire-and-forget (a failed record never blocks a boot). Settings → Admin → usage totals them per day (last 31 days), per month (last 12 months) and per user — the number to reconcile against the agreement. If the agreement defines a session differently, change the report to its definition; never estimate.
- **Charging credits** needs no extra permission beyond the commercial licence itself; the monetization model is our business decision.
- **History:** the 2026-07-31 negotiation quoted ~$10,000 per 8,000 API calls and WebContainer went local-dev only (SPEC §6); the 500-sessions/month ToS reading was never a usable on-ramp. Kept so the reversal is understood, not re-litigated.

## Together CodeSandbox (commercial API — the built §8 alternative runtime)

- **Why it matters here:** self-serve commercial terms (API key, published usage rates, no
  negotiation) where StackBlitz requires a contract from a vendor that has not answered. The
  provider is BUILT and selected per-build via `VITE_SANDBOX_PROVIDER` (`spec/sandbox-seam.md`).
- **A deploy that runs on the CodeSandbox provider does not serve WebContainers**, so the StackBlitz
  terms do not apply to that build — they bind per-RUNTIME, not per-product. (CodeSandbox is
  disabled in `ENABLED_SANDBOX_PROVIDERS` since the Nodepod cutover; this section is kept as its record.)
- Costs are usage-billed to our workspace (VM-hours by tier + API request caps —
  `spec/sandbox-codesandbox.md` §7); commercial use is within their published API terms. Get the
  paid-plan tier ("SDK lite" restrictions on the free Build plan are unverified) confirmed before
  external users ride it.
- Data room: keep the CodeSandbox plan/terms alongside the StackBlitz item below — either runtime
  must be the "properly licensed sandbox" answer.

## Anthropic

Commercial API terms via the Console org (Appendix A.1). User prompts/content pass to the API — disclosed in the Privacy Policy (SPEC §5A). We never route end-user traffic through consumer Claude subscriptions (prohibited); platform key only.

## Our outbound terms (before first external user — with SPEC §5A)

- ToS + Privacy Policy live; **users own the games they create**; we take only the hosting/display license needed for shared builds and gallery.
- Asset-pack license text for store assets used in user games (SPEC open question #5).
- Account deletion / data retention reviewed per jurisdiction (SPEC open question #10).

## Acquisition data-room checklist (keep current)

- [ ] MIT notices retained; FORK_BASE.md current
- [ ] StackBlitz agreement (2026-12-11), client ID's Allowed sites list, and the session-count definition on file
- [ ] Anthropic commercial terms accepted under company org
- [ ] ToS/Privacy versions archived; user-IP clause present
- [ ] Ledger financial records complete (append-only by design)
- [ ] License-service integration documented (no PayPal integration in-platform — validated via our own service)
- [ ] Sandbox-swap plan documented (vendor-dependency mitigation)
