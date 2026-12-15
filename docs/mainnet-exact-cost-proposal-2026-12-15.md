# Mainnet exact unsigned cost proposal — 15 December 2026

Read-only quotes establish the Loader upload fee projection and four setup subtotals. **The funding proposal remains incomplete and unapproved.** The 15 SOL ceiling still includes one protected 3 SOL reserve. No budget configuration, signer, signature, transfer, deployment or activation changed.

## Exact artifact and fresh observations

The selected artifact is the actual clean checkpoint-A build `6366423a92ca1287b5777cab555d8401f65254a5`, contract tree `ea60b22409622da8d1eca5bfb7a2594890960ed1`: 1,146,720 bytes, ELF SHA-256 `148a139948174fc05f9278d6432308502448423073f2859e8ddb4c12dccbde78`. Clean checkpoint B `b6bf33fb49e29e49180c84a8f454710308537586` independently reproduced those bytes; its build provenance remains separate from A. Neither build admits the release or supplies the full deployed ProgramData hash.

The maintained Loader quote completed at **04:47:04.012 UTC / 11:47:04.012 Bangkok**. Its deterministic public buffer, selected program and ProgramData were absent at finalized slot **481679897**. Its four fee classes were genuinely sampled at slots **481679918–481679921**. It produced 1,277 unsigned messages: create-buffer, 1,275 writes and deploy; the largest wire was 1,216 bytes. Multiplying the genuine fee-class samples by their exact message counts gives **12,770,000 lamports** at zero priority bid. This is a projection for that unsigned inventory, not a later execution guarantee. The generic deployment estimator gives 12,780,000 because it assumes two additional setup/finalization signatures; it is not the exact message inventory.

Four setup messages were quoted during **04:48:02.898–04:48:06.813 UTC / 11:48:02.898–11:48:06.813 Bangkok**. A finalized bank at slot **481680203** found the selected program, ProgramData, router, price configuration, current/first-revision asset configuration and global agency configuration absent. The selected deployment payer, operator, admin/upgrade owner, price attestor and current guardian watcher accounts were also absent, with zero lamports. These observations do not establish current pool liquidity or financial readiness.

The setup fee-payer allocation reuses the earlier public planning proposal: operator pays the router message; admin pays the other three. It remains a cost proposal, not operational authorization.

| Setup item | Direct rent payer | Fresh rent | Fresh message fee |
|---|---|---:|---:|
| Initialize 131-byte router | Operator | 666,925 | 10,000 |
| Configure embedded guard | None | 0 | 5,000 |
| Initialize 40-byte price configuration | Admin | 432,600 | 10,000 |
| Initialize two 177-byte primary-asset accounts | Admin | 1,570,750 | 5,000 |
| **Four-message subtotal** | | **2,670,275** | **30,000** |

Setup fee contexts were slots 481680210, 481680211, 481680213 and 481680215. Rent RPC responses do not supply context slots; their observation interval is retained separately. The unsigned messages and their blockhashes are time-sensitive review artifacts, never reusable signing requests.

## Known partial funding subtotal

| Item | Lamports |
|---|---:|
| Permanent program and ProgramData rent | 2,953,671,775 |
| Exact Loader-prefix fee projection | 12,770,000 |
| Four setup rents | 2,670,275 |
| Four setup message fees | 30,000 |
| Single protected operating reserve | 3,000,000,000 |
| **Known partial subtotal** | **5,969,142,050 — 5.969142050 SOL** |

The temporary buffer rent is 2,953,228,875 lamports. The quoted same-payer fresh Loader sequence reuses its refunded funding before ProgramData funding; it is not added as a second permanent rent charge. Changed execution order, refund recipient or retained/abandoned buffers require a new peak-capital calculation.

The existing selected mint and canonical pool require no proposed new token/pool creation or liquidity addition, so **new-liquidity principal is proposed as zero for that scope**. Canary purchase principal, service fees and slippage remain separate unknown costs. No approved budget field was filled from this proposal.

## Exact costs still open

- **Additional initialization:** global AgencyConfigV3 is absent; its 117-byte rent was freshly quoted as 630,875 lamports, separately excluded until its exact initialization message is defined. Bind the nondefault promotion-billing recipient, published protocol/rules revision and any additional treasury/automation/ATA setup. The four quoted messages do not configure this account.
- **Lookup tables:** specify both launch-reserve and buyback table authorities, rent/fee payers, exact address entries, creation/extension batches, warmup and lifecycle/cleanup messages.
- **Retries and uncertainty:** specify finite per-stage attempt caps, known-failure/expiry handling, uncertain-original reconciliation and any abandoned-buffer/cleanup exposure. Historical contingency allowances are not proof of bounded current retries.
- **Canary and guardian:** define exact bounded case messages, identities, token/SOL principal, service fees, account rents, slippage/min-out, drill call counts, stop/recovery and cleanup. The documented guardian operational allocation and earlier illustrative canary amounts do not replace a complete current message ledger.
- **Funding and total fees:** include exact source-to-payer and payer-to-role funding messages and all additional setup/LUT/drill/canary/recovery fees. Refresh balances and blockhashes before any separately authorized action.

The six complete budget fields remain unresolved as approved budgets, although their Loader/four-setup components are now priced. Release review, full deployed ProgramData, custody/runtime admission and all fourteen genuine Mainnet acceptance cases remain open. Mainnet is still no-go.

[Exact public quote evidence](evidence/mainnet-exact-loader-setup-cost-2026-12-15.json) retains fresh fee/rent/account observations, unsigned setup messages, the retained Loader inventory hash and separate A/B provenance. The original rent-only observation remains historical evidence; this proposal does not overwrite it.
