# Owner decisions

Recorded 20 December 2026, on conditional approval of P0.

1. Reserve rounding: final-installment true-up, for example `[33, 33, 34]`. Specifications and regression tests updated.
2. Manager exemption: no zero-value financial posting. Statements and audit history show EUR 0.00 and the exemption reason.
3. All missing user roles are implemented with strict permissions and tenant isolation.
4. The redundant ZIP is removed after all extracted files were verified.
5. Dependencies must be stable, compatible and security-checked.
6. P1a stays local-only with synthetic data. No paid services or external API costs.
7. Remaining conflicts in `docs/P0_REPORT.md` are resolved (section 8 of that report).
8. Pull request 1 and CI results are monitored. Failing builds are not merged.

Scope of P1a: allocation engine, customizable services, equal, ownership-share and mixed allocation, automatic manager compensation and exemptions, recurring and exceptional expenses, monthly statements, partial payments and balances, receipts, immutable financial history, Greek and English UI, responsive layouts, automated tests.

Cost assumption: P1a has zero external cost. Pricing and unit-economics assumptions in `business/` are unchanged and not used by the app.
