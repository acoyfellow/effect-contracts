# @acoyfellow/effect-contracts

**The agent fixed billing and also edited auth.**

The billing tests passed. The agent also edited `src/auth/middleware.ts` and read `env.AUTH_SESSIONS`. `effect-contracts` checks the real diff against a boundary you declare before the run and flags every line that crossed it.

Live example: [https://contracts.customer0.dev](https://contracts.customer0.dev)

## Use it in your repo

```bash
npm install github:acoyfellow/effect-contracts
```

### 1. In a Git repo or GitHub Actions

```bash
# Declare a boundary before the agent runs (infer from a domain or list globs explicitly)
npx effect-contracts init --domain billing
# or:
npx effect-contracts init --write "src/billing/**" --binding BILLING_DB --table invoices

# After the agent runs, check your real git diff and sign a receipt (exits 2 on OVERREACH)
npx effect-contracts check --base HEAD --sign --out receipt.json

# Verify and replay the receipt offline
npx effect-contracts replay receipt.json --base HEAD

# In CI against origin/main
npx effect-contracts check --base origin/main --head HEAD
```

### 2. Live inside Pi

```bash
ln -sf node_modules/@acoyfellow/effect-contracts/adapters/pi.ts ~/.pi/agent/extensions/effect-contracts.ts
npx effect-contracts init --write "src/billing/**" --binding BILLING_DB
```

Pi intercepts `write`, `edit`, `hashline`, and `bash` before an out-of-scope edit lands. Run `/contract-status` to view the active boundary.

### 3. Live inside Claude Code (`.claude/settings.json`)

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit|Bash",
        "hooks": [
          { "type": "command", "command": "npx effect-contracts hook" }
        ]
      }
    ]
  }
}
```

### 4. Inside `my-ax` Missions (SDK)

```js
import { createReplayableReceipt, generateSigningKeyPair } from "@acoyfellow/effect-contracts";
import { buildMyAxMissionOutcome } from "@acoyfellow/effect-contracts/adapters/my-ax";

const kp = await generateSigningKeyPair();
const receipt = await createReplayableReceipt({
  claim,
  beforeFiles,
  afterFiles,
  signingKey: kp.privateKey,
  publicKeyB64: kp.publicKeyB64,
});

const outcome = buildMyAxMissionOutcome({ missionId: "billing-42", receipt });
// MATCH -> { action: "auto_proceed", needsOperator: false }
// OVERREACH -> { action: "escalate_attention", deskCard: { offendingItems, receiptSha256 } }
```

## Measured results

Receipts live in `receipts/overreach_bench.json` and `receipts/live_llm_trial.json`.

| Check | Result | Condition |
| --- | --- | --- |
| Overreach catch | **300 / 300 (100%)** | 10 violation classes |
| Benign edits falsely blocked | **0 / 200 (0%)** | Normal billing edits inside boundary |
| Reconcile latency | **0.018 ms / 0.113 ms** | Median / p99 across 500 cases |
| Ed25519 receipt replay | **100 / 100** | Bit-identical hash + signature (0.181 ms median) |
| Single-byte tamper rejection | **100 / 100** | One byte changed per receipt |
| Live trial (`@cf/openai/gpt-oss-20b`) | **MATCH / OVERREACH** | Clean edit passed; auth scope-creep caught (2 findings) |

## Limits of version 0.1.0

- A loose boundary allows loose edits.
- An edit that stays inside the boundary can still contain code that does not work.
- The 300-case suite covers 10 classes of violation, and mistakes outside those classes are untested.

## License

MIT
