# AGENTS.md — effect-contracts

## Rules

1. One canonical owner per concept:
   - Claim schema & width budget: `src/claim.mjs`
   - Alchemy Domain compiler: `src/alchemy-compiler.mjs`
   - Deterministic reconciler: `src/reconcile.mjs`
   - Replayable Receipt (`receipt.v1`): `src/receipt.mjs`
2. Pure `src/` modules must never import `node:*` builtins so Node and Cloudflare Workers (`workerd`) execute bit-identical reconciliation and receipt replay.
3. Public Worker (`wrangler.jsonc`) must never declare an `AI` binding.
4. Any change to a golden path in `paths/registry.json` requires passing `spock` ok + broken mutant checks and refreshing `specs/drift-lock.json` via `node scripts/verify-drift-lock.mjs --update`.
5. Run `npm run ci` before every commit or deploy.
