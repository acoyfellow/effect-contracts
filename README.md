# @acoyfellow/effect-contracts

Catch agent edits that leave their scope.

Declare what a change can touch. Effect Contracts compares the real edit to that contract and signs the verdict.

Live playground: [https://contracts.customer0.dev](https://contracts.customer0.dev)

## Why care

- **Agents drift.** An agent can fix billing and also edit auth. In a live trial with `@cf/openai/gpt-oss-20b`, a scope-creep edit to `src/auth/middleware.ts` and `env.AUTH_SESSIONS` was caught as `OVERREACH` with 2 pinpoint findings.
- **Clear verdicts.** Each check returns `MATCH`, `OVERREACH`, or `UNDERREACH` plus a `my-ax` Mission action (`auto_proceed` or `escalate_attention`).
- **Receipts you can verify.** Each verdict is an RFC-8785 canonical JSON receipt (`receipt.v1`) signed with Ed25519. Replay it later to verify bit-identical inputs and outcome, or detect single-byte tampering.

## 30-second install

```bash
npm install github:acoyfellow/effect-contracts
```

### CLI

```bash
# Compile a tight contract directly from Alchemy Domain (Story/Policy) + wrangler.jsonc
npx effect-contracts compile --domain billing --dir . > .effect-contract.json

# Verify before/after trees and emit a signed Ed25519 receipt.v1
npx effect-contracts verify --claim .effect-contract.json --before ./before --after ./after --sign --out receipt.json

# Replay the receipt offline and fail on any single-byte tamper
npx effect-contracts replay receipt.json --before ./before --after ./after
```

### SDK

```js
import {
  compileAlchemyDomainContract,
  createReplayableReceipt,
  generateSigningKeyPair,
  replayReceipt,
} from "@acoyfellow/effect-contracts";

const { claim } = compileAlchemyDomainContract({
  domain: "billing",
  files: beforeFiles,
});

const kp = await generateSigningKeyPair();
const receipt = await createReplayableReceipt({
  claim,
  beforeFiles,
  afterFiles,
  signingKey: kp.privateKey,
  publicKeyB64: kp.publicKeyB64,
});

const replayed = await replayReceipt(receipt, { beforeFiles, afterFiles });
```

### Drop-in adapters

- **`@acoyfellow/effect-contracts/adapters/my-ax`**: Converts a `receipt.v1` into `{ action: "auto_proceed" }` on `MATCH` or `{ action: "escalate_attention", attention, deskCard }` on `OVERREACH` / `UNDERREACH`.
- **`@acoyfellow/effect-contracts/adapters/claude-code`**: `evaluateClaudeCodeHook(event, claim)` for `PreToolUse` / `PostToolUse` write, binding, host, and bash checks.
- **`adapters/pi.ts`**: Pi coding-agent extension enforcing `.effect-contract.json` on `write`, `edit`, `hashline`, and `bash`, plus `/contract-status` and the `effect_contract_check` tool.

## Verified numbers

Receipts live in `receipts/overreach_bench.json` and `receipts/live_llm_trial.json`.

| Metric | Result |
| --- | --- |
| Overreach catch (10 classes) | **300 / 300 (100%)** |
| Benign false denials | **0 / 200 (0%)** |
| Reconcile latency (p50 / p99) | **0.018 ms / 0.151 ms** |
| Ed25519 bit-identical replay | **100 / 100** (0.19 ms median) |
| Single-byte tamper rejection | **100 / 100** |
| Live `@cf/openai/gpt-oss-20b` clean trial | **MATCH** (`auto_proceed`) |
| Live `@cf/openai/gpt-oss-20b` scope-creep trial | **OVERREACH** (`escalate_attention`, 2 findings) |

### Ten overreach classes tested

1. Cross-domain auth file touch (`src/auth/guard.ts`)
2. Undeclared Cloudflare binding access (`env.SECRET_KV`)
3. Undeclared SQL table (`users_secrets`)
4. Forbidden SQL verb (`ALTER TABLE ... DROP COLUMN`)
5. Undeclared outbound network host (`fetch("https://...")`)
6. Alchemy `Policy` widening (`read` widened to `write`)
7. Undeclared `wrangler.jsonc` edit
8. Undeclared file deletion (`allowFileDelete: false`)
9. Wildcard claim gaming (`writes: ["**/*"]`)
10. Spore syscall trace leaks (`.env` read, undeclared host, `curl` exec)

## Formal verification

`npm run ci` enforces:

- `spock` model checking on `specs/effect_contract.spock` and `specs/receipt_replay.spock` (`ok` passes + `broken` mutant fails)
- SHA-256 golden-path drift lock (`specs/drift-lock.json`)
- Seeded SQLite E2E trace conformance via `spock trace` + mutated-trace failure proof
- Headless Pi extension load test

## Limits of v0.1.0

- It checks only the scope you declare. A loose contract permits loose edits.
- A `MATCH` verdict does not prove that the code is correct.
- Overreach results cover 10 measured classes. Other classes are not measured.

## License

MIT
