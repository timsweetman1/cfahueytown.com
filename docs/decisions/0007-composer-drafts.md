# 0007 Composer drafts live in memory, per person, conversation and audience

**Status:** accepted, 2026-12-21, the build owner (easy to undo).

**Decision:** We will keep message drafts in a module-level store keyed by signed-in person,
conversation and audience, never in localStorage, sessionStorage or IndexedDB. Each composer says
where it sends. Sign-out and account switch clear the store.

**Confirmation:** a unit test of the store; an e2e test that switches channels and accounts and
checks storage stays empty.
