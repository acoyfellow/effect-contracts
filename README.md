# @acoyfellow/effect-contracts

**Your agent only touches what you allow.**

This is a thin check between your coding agent and your repo. You list what a task may touch. After the agent edits, the check reads the real diff and names every change outside that list. Tests pass when an agent edits auth during a billing fix. This check fails.

Live example: [contracts.customer0.dev](https://contracts.customer0.dev)

## How it looks

You write a boundary file for the task:

```json
{
  "writes": ["src/billing/**"],
  "bindings": ["BILLING_DB"],
  "sql": {
    "tables": ["invoices"],
    "verbs": ["SELECT"]
  }
}
```

The agent edits billing, and also edits auth. You run the check:

```
$ npx effect-contracts check

✕  src/auth/middleware.ts:1    file is not in writes
✕  src/billing/invoices.ts:5   env.AUTH_SESSIONS is not in bindings

OVERREACH  2 changes outside the boundary · exit 2
```

Exit code `0` means every change is inside the boundary. Exit code `2` means at least one change is outside it.

## Install

```bash
npm install github:acoyfellow/effect-contracts
```

## Write the boundary

Save the boundary as `.effect-contract.json` in the repo root. Write it by hand, or generate it:

```bash
# List what the task may touch
npx effect-contracts init --write "src/billing/**" --binding BILLING_DB --table invoices

# Or infer it from one domain: the files under src/billing/ and the bindings
# that code uses in wrangler.jsonc
npx effect-contracts init --domain billing
```

The file can list:

| Field | What it allows |
| --- | --- |
| `writes` | File globs the agent may change |
| `bindings` | `env` bindings the code may use |
| `sql.tables`, `sql.verbs` | SQL tables and statements such as `SELECT` or `INSERT` |
| `net` | Outbound hosts |
| `exec` | Shell commands |

## Add it to your workflow

### Git and CI

```bash
# After the agent edits, check uncommitted changes against HEAD
npx effect-contracts check --base HEAD

# Save a signed receipt of the result
npx effect-contracts check --base HEAD --sign --out receipt.json

# Later, prove the receipt matches the same diff and was not changed
npx effect-contracts replay receipt.json --base HEAD

# In CI, check a branch against main
npx effect-contracts check --base origin/main --head HEAD
```

### Claude Code

Add a hook to `.claude/settings.json`. Claude Code then blocks a write or edit outside the boundary before it lands.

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

If the repo has no `.effect-contract.json`, the hook allows every call.

### Pi

Link the extension once:

```bash
ln -sf "$PWD/node_modules/@acoyfellow/effect-contracts/adapters/pi.ts" \
  ~/.pi/agent/extensions/effect-contracts.ts
```

Pi then blocks `write`, `edit`, `hashline`, and `bash` calls that go outside `.effect-contract.json`. Run `/contract-status` inside Pi to see the active boundary.

### JavaScript

Use the library inside tests, scripts, or a Cloudflare Worker:

```js
import { createReplayableReceipt } from "@acoyfellow/effect-contracts";

const receipt = await createReplayableReceipt({
  claim: {
    writes: ["src/billing/**"],
    bindings: ["BILLING_DB"],
    sql: { tables: ["invoices"], verbs: ["SELECT"] },
  },
  beforeFiles,
  afterFiles,
});

if (!receipt.payload.ok) {
  console.error(receipt.payload.evidence);
  process.exit(2);
}
```

`beforeFiles` and `afterFiles` map file paths to file contents.

### my-ax Missions (internal)

```js
import { buildMyAxMissionOutcome } from "@acoyfellow/effect-contracts/adapters/my-ax";

const outcome = buildMyAxMissionOutcome({ missionId: "billing-42", receipt });
```

A passing check returns `action: "auto_proceed"`. A failing check returns `action: "escalate_attention"`, with the failing files on a Desk card.

## What it flags

Each of these fails the check and names the file and line:

1. A file outside the allowed paths, such as `src/auth/middleware.ts` during a billing task
2. An env binding you did not list, such as `env.AUTH_SESSIONS`
3. A SQL table you did not list
4. A SQL verb you did not allow, such as `ALTER TABLE ... DROP COLUMN`
5. A host you did not list
6. A policy widened from read to write, admin, or delete
7. A `wrangler.jsonc` edit without permission
8. A file delete when deletes are not allowed
9. A boundary that is too wide, such as every file or a wildcard host
10. A command or sensitive read you did not list, such as reading `.env` or running `curl`

## Results

Measured by `bench/overreach_bench.mjs` and `bench/live_llm_trial.mjs`. Raw data is in `receipts/overreach_bench.json` and `receipts/live_llm_trial.json`.

| Test | Result | Cases |
| --- | ---: | --- |
| Violations caught | 300 / 300 | Edits across the 10 cases above |
| Safe edits blocked | 0 / 200 | Normal billing edits inside the boundary |
| Time per check | 0.018 ms | Median of 500 checks. The slowest 1% took up to 0.113 ms |
| Receipts replayed | 100 / 100 | Same hash and valid signature on replay |
| Tampered receipts rejected | 100 / 100 | One byte changed in each receipt |
| Live model run | 2 / 2 | `@cf/openai/gpt-oss-20b`: the clean edit passed and the auth edit was caught |

## Limits

- A loose boundary allows loose edits. The check is only as tight as the list you write.
- An edit inside the boundary can still be wrong. Keep your tests.
- The test suite covers the 10 cases above. Other kinds of mistakes are untested.

## License

MIT
