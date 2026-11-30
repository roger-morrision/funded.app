From the confirmed repository root, the fresh Loader quote tool accepts an explicitly selected public handoff:

```text
node scripts/quote-fresh-loader-messages.mjs --handoff CURRENT_PUBLIC_HANDOFF_JSON --output-dir tmp/current-loader-quote --validate-only
```

This local mode checks the frozen candidate's source, contract tree, ELF hash and
length, the selected public payer/admin/program, and its canonical ProgramData
address. It does not construct a connection or contact RPC. Its output explicitly
leaves fresh-account checks, rent/fee verification and complete costs unverified.
No signer or key is loaded, and no quote file is published in this mode.

The handoff contains `productionArtifact`, `productionQuote` and
`productionInit.keys`. `productionArtifact.file` selects the retained public ELF.
The source/tree/hash/length must agree with `config/mainnet-review-candidate.json`;
public roles must agree with `config/mainnet-deployment-plan.json`. The retained
November 22 handoff is historical and fails this current-candidate guard.

Omitting `--validate-only` retains the existing finalized public RPC account,
rent and fee queries, packet sizing and unsigned prefix publication. This still
quotes only the deployment prefix. It neither completes the wallet funding table
nor grants independent review, signatures, spending, activation or go-live.
Cached rent amounts must match fresh observations, and blockhashes/fees require
refresh before any separately authorized execution. Existing reconciliation and
stop criteria remain mandatory.
