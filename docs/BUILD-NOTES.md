# OD-2 build notes

The decisions for this work live in [docs/decisions/](decisions/README.md). This file does not repeat them.

- Spec: the OD-2 spec Blueprint in the Obvious project. Criteria and status: the OD-2 acceptance criteria spreadsheet (56 rows, one per criterion). Builders and checkers work from the full criterion text there.
- Every child PR targets `release/od1-20261217-015255` and is squash-merged there once CI is green. Nothing merges to `main` or deploys to production.
- Order: the learner orientation ships first (WP1 staging, WP3 card step, WP4 owner release control, WP7 card screen, WP8 real course version, checked by CK-S, CK-R, CK-K). The staff side follows (WP2 roster and B05 server, WP6 message drafts, WP5 B05 screens, checked by CK-H, CK-M). Then WP9 records and WP10 the release-candidate walk.
- Uniform sizes (shirt, shoes and so on) are not collected in the app. New hires give them to someone outside the app for now.
- Staging data stays synthetic. Real course text and photos stay in the private source outside every checkout.
