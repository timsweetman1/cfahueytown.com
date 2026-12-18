# D7c: coverage, owner view and administration

Routes:

- `/orientation/coverage`: leaders land here; reads only assignments where the existing assignment view is `lead`. Trainer choices are active people whose scope covers that station. Staffing adds a trainer/substitute using `assign`; decisions use `approve`/`reopen` with a date and required reason.
- `/orientation/owner`: managers land here. The records link preserves the existing Add, CSV preview, cycles and receipts screen.
- `/orientation/admin`: requires `grants.admin` or `templates.publish`. It has no roster. Grant and template actions retain their existing capability checks. Course releases show existing status; this screen does not change course status.

New GET operations: `coverage`, `owner`, `admin` (including `action=audit`). No production schema migration or dependency was added.

Owner counts overlap. The server builds each set once and uses that same set for its count and filtered rows (`owner?filter=...`). Definitions:

- Invited: active non-manager, not enrolled, and not staged.
- In progress: some unfinished orientation progress or an unsigned station assignment.
- Stalled: unfinished orientation or station work with no activity for seven days.
- Awaiting observer: an unsigned station has a step without an effective observation.
- Needs another rep: an unsigned station has a latest effective observation below level 3.
- Cleared: at least one current station assignment and every current station is signed off.
- Due for recertification: an explicitly assigned repeat orientation is unfinished. No recurring expiry policy is inferred.

Station counts use only the latest cycle per person/station and the existing observation correction rules. Orientation progress respects pinned course versions.

Recovery includes expired setup invitations, failed staging sink deliveries and active non-managers without station assignments. The sink now records failed delivery attempts and changes a failed row to delivered on a successful retry. The additive sink column is staging-only; production without a sink returns an empty failure list.

Audit CSV includes existing command and training event identifiers, operation, actor ID and timestamp. It omits command payloads and message bodies. Synthetic fixtures only are used in tests and screenshots.

Validation: `npm test`, `npm run build`, `npm run budget`, `npm run privacy-scan`, `npm run e2e`. Browser tests use one worker and both configured viewports (390×844 at scale 2; 1366×768 at scale 1). Screenshots are written under `~/Work/od1/evidence/d7c/`.
