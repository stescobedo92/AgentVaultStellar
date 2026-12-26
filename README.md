# AgentVaultStellar

**The wallet AI agents can't drain.**

An AI agent that pays for things needs a key, and whoever controls the agent controls that key.
One prompt injection, one bug or one endless loop is enough to empty the wallet.
AgentVaultStellar keeps the money in a Stellar smart contract, which checks every payment against the owner's rules.

![The web app during the demo: a 5 XLM payment went through, and a 500 XLM payment was blocked because it does not fit the limits](docs/web-app.png)

It is for anyone who lets software spend money without a person approving each payment: agents that buy API credits,
data or compute, and the teams that run them. The agent keeps working on its own, and the most it can lose in a day is
a number you chose.

## How it works

```mermaid
flowchart LR
    Owner(["Owner"]) -->|"sets rules, pauses, withdraws"| Vault
    Agent(["AI agent"]) -->|"pay(to, amount, memo)"| Vault
    subgraph Vault["Vault contract on Stellar"]
        direction TB
        C1["Not paused?"] --> C2["Amount above zero?"] --> C3["Within the limit per payment?"]
        C3 --> C4["Destination allowed?"] --> C5["Within today's budget?"]
    end
    Vault -->|"every check passes"| Paid["The payment is made"]
    Vault -->|"any check fails"| Blocked["Typed error, no money moves"]
```

The vault has two keys with different powers. The **owner** sets the rules and can take the money out. The **agent** can
only call `pay`. A stolen agent key is still bound by every rule, and the owner can stop it with one transaction.

| Call | Who | What it does |
| --- | --- | --- |
| `initialize` | Owner, once | Sets the owner, agent, token, limit per payment and daily budget |
| `deposit` | Anyone | Adds money to the vault |
| `pay` | Agent | Pays an allowed destination, within the rules |
| `set_rules` | Owner | Changes the limit per payment and the daily budget |
| `add_to_allowlist`, `remove_from_allowlist` | Owner | Chooses who can be paid |
| `pause`, `unpause` | Owner | Kill switch for all agent payments |
| `withdraw` | Owner | Takes money out, even while paused |
| `get_state` | Anyone | Reads the rules and what was spent today |

## Live on testnet

Contract [`CAVLFBBYJ42YQ4ZTGYWOAVBOPEXXBTSDGRS45QYULNU6SB2F4V3BQPX4`](https://stellar.expert/explorer/testnet/contract/CAVLFBBYJ42YQ4ZTGYWOAVBOPEXXBTSDGRS45QYULNU6SB2F4V3BQPX4)

This is what the demo did on that contract, with a limit of 10 XLM per payment and 25 XLM per day. Blocked payments are
real transactions too, so you can look up each one.

| The agent tries | Expected outcome | Transaction |
| --- | --- | --- |
| 5 XLM to an allowed destination | Paid | [2a3da177](https://stellar.expert/explorer/testnet/tx/2a3da177bc39b011403d6759a9c65d9a9d2961bf09306c2cfa79aed62be071bc) |
| 500 XLM, after a prompt injection | Blocked, `ExceedsPerPayment` | [8919bff6](https://stellar.expert/explorer/testnet/tx/8919bff6bda77ffa160291a69ccee5ac6300cb4fea2d12f9b8b0f6ec9bcf8a9a) |
| 1 XLM to an unknown address | Blocked, `NotAllowlisted` | [b1e96484](https://stellar.expert/explorer/testnet/tx/b1e96484af0e753424c44ba850df4b9ae7b824b6fd79ad76312971f36affb244) |
| 5 XLM again and again | Paid 4 times, until 25 XLM are spent | [4454e63f](https://stellar.expert/explorer/testnet/tx/4454e63f1b0a2c4f3784d4fcce333af3331a862722f751d56c2a9a0c5ec5021d), [9c34ef23](https://stellar.expert/explorer/testnet/tx/9c34ef23f6563d3c32a574edb0e7432ac00e08661f977e97664c37baea5f7189), [5189495a](https://stellar.expert/explorer/testnet/tx/5189495a73e0ed689920720d0012529580d64633eb5e8c2ea8a054489547a1a8), [d6463360](https://stellar.expert/explorer/testnet/tx/d6463360444ba4f4138dc413fd4d8641bab9b7a988469da5ac9855e37484213a) |
| 5 XLM once more | Blocked, `ExceedsDailyBudget` | [296274eb](https://stellar.expert/explorer/testnet/tx/296274eb7fc6188516d2e41c4a2f6f6348da693fdb78a6ba5e28d6f5557c3cf5) |

The vault went from 1,000 to 975 XLM: exactly the five valid payments.

## Run it

### Requirements

- [Rust](https://rustup.rs) through rustup, plus a C compiler. The right toolchain installs itself from `rust-toolchain.toml`.
- [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli) 30.1. On Linux it needs `libdbus-1-3`.
- [Node.js](https://nodejs.org) 22.12 or newer, for the web app.

You do not need an account or any XLM. The deploy script creates testnet accounts and funds them.

### 1. Deploy your own vault

```bash
./scripts/deploy.sh        # Linux, macOS, Git Bash
```

On Windows PowerShell, run every script in this guide like this instead:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/deploy.ps1
```

This creates the accounts, builds and deploys the contract, sets the rules, allows one destination and deposits
1,000 XLM. It writes the public IDs to `config/testnet.json` and the testnet keys to `.env`, which Git ignores.

### 2. Let the agent try to drain it

```bash
./scripts/demo.sh
```

You should see the outcomes from the table above, each with its transaction link. After every attempt the agent reads
the vault again and stops with an error if the balance or the budget is off by even one stroop. You can repeat the demo:
the script first signs as the owner to allow 25 XLM more for today.

### 3. Open the web app

```bash
cd web
npm ci
npm run dev                # http://localhost:5173
```

**Run demo** sends the same payments from the browser while the budget fills up. It uses what is left of today's budget,
so if you just ran step 2, raise the budget in the owner controls or deploy again to see payments go through.

To use the **owner controls**, install [Freighter](https://freighter.app), switch it to Testnet and import the
`OWNER_SECRET` from your `.env`.

If you skip steps 1 and 2, the page shows the live vault above, but you cannot sign for it.

## Tests

```bash
cargo test --workspace     # contract and agent
cd web && npm test         # web app
./scripts/deploy.test.sh   # deploy script, with a fake CLI
./scripts/e2e.sh           # everything on testnet, about 2 minutes
```

The end-to-end test deploys a separate vault and checks balances and `spent_today` on the ledger. It runs the demo while
a stranger attacks the vault, and then the agent tries every owner function while the owner uses them. It also checks
that nothing gets paid while the vault is paused or when it holds too little.

## Project layout

| Folder | Contents |
| --- | --- |
| `contracts/agent_vault_stellar` | The Soroban contract, in Rust |
| `agent` | The agent simulator and the end-to-end test, in Rust |
| `web` | The web app, in React and TypeScript. It talks straight to the Stellar RPC, with no backend |
| `scripts` | Deploy, demo and end-to-end test, for bash and PowerShell |
| `config` | The deployed IDs and the demo script that the agent and the web app share |

## Design decisions

- **The rules live in the contract, not in the agent.** Limits in a prompt or in the agent's code disappear as soon as
  someone takes over the agent. The contract does not care who holds the agent's key.
- **Blocked payments go on the ledger.** Wallets normally stop when a simulation fails. The demo submits anyway, so each
  block is a failed transaction that anyone can verify, and the reason comes from the ledger. The agent pays the network
  fee for these.
- **Pausing stops the agent, not the owner.** After an incident the owner can pause first and then withdraw.
- **`initialize` is a separate call.** Someone could initialize a new contract before you do, but only as their own
  vault: the owner has to sign, and it works only once. The deploy script deposits money only after its own
  `initialize` succeeded.
- **All state is one storage entry.** Every check reads the same snapshot, and a failed payment changes nothing.
- **Changing the rules does not reset the day.** What was already spent today still counts against the new budget.

## Limitations

- This is a hackathon project on testnet. Nobody has audited the contract, so do not use it with real money.
- The agent is a scripted simulator, not a language model. It plays an agent that has already been fooled.
- The rules limit the damage but do not judge a purchase. A fooled agent can still waste today's budget at an allowed
  destination.
- The budget resets at 00:00 UTC, so an agent can spend two budgets within minutes around midnight.
- A vault holds one token and has one agent. Changing either means deploying a new vault, and there is no upgrade path.
- The allowlist shares the single storage entry, so it suits dozens of destinations, not thousands.
- The network archives contracts that nobody uses. After 7 to 30 days without a payment or a rule change, a vault may
  have to be restored before its next call.
- The payment history comes from contract events, which the public RPC keeps for 7 days. Blocked payments emit no events
  and only show up as failed transactions.
- The owner controls were tested on testnet with a stand-in that speaks Freighter's message protocol, not with the
  Freighter extension itself. Freighter's library also announces a successor, `@stellar/varial-sdk`.
- `npm run dev` puts the agent's testnet key in the local page so that **Run demo** works with one click. Builds never
  contain it and ask for the key instead.
- Testnet is reset a few times a year, which deletes every contract. Run the deploy script again after a reset.

## Roadmap

1. Expose `pay` as an MCP tool, so any agent can use the vault without custom code.
2. Pay for web APIs over x402, with the vault as the source of funds.
3. Budgets per destination, and a rolling 24-hour window instead of a fixed day.
4. Several agents and tokens per vault, starting with USDC.
5. An alert to the owner when a payment is blocked, and an external audit before mainnet.

## License

[MIT](LICENSE)
