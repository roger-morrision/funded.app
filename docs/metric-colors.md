# Metric number colours

Every metric number on every page, tab and pop-up gets a colour from what it means. Nothing is
left in plain white. The colours are ones the site already had; no new colour values.

Code: `src/features/experience/metric-roles.js` (roles, colours, label words) and
`src/features/experience/metric-accents.js` (applies them). It watches the whole page, so
content rendered later (tab switches, pop-ups, live updates) is coloured too.

## Roles

| Role | Colour | Meaning | Examples |
|---|---|---|---|
| `success` | `--fv-success` green `#73e8c3` | paid, claimed, earned, received, delivered, closed; positive change (`+`) | Paid rewards, Holder rewards paid, Wallet received, Closed airdrops, coin price |
| `accent` | `--fv-accent` orange `#f4a340` | claimable, unclaimed, ready, owed: needs your action | Claimable now, Unclaimed, Direct referral rate |
| `info` | `--fv-info` blue `#8fb2f0` | upcoming, pending, awaiting; counts (launches, creators, wallets, airdrops, referrals) | Qualified creators, Total airdrops, Launches, Second-level rate |
| `violet` | `--fv-violet` | rates, shares, percentages, progress | Conversion rate, Delivered %, 8% to migration |
| `amount` | `--fv-warning` soft gold `#f1c873` (or the component's `--metric-neutral-color`) | plain amounts: fees, balances, allocations, prizes, bonuses | Fees, Allocation 30,000,000, Creator bonus 0.00002 SOL |
| `danger` | `--fv-danger` red `#f78989` | negative change (`−`) | −4.2% |
| `muted` | `--fv-text-muted` grey | placeholders and unknowns | —, Loading…, unavailable |
| market kinds | existing kind colours | one colour per kind of market figure | market cap `#8fb2f0`, liquidity / buyback balance `#5fd4e8`, holders `#b79cf2`, volume `#f1c873`, trades `#9ad97a`, burned `#f59e6b` |

Labels stay muted grey. Every role colour is at least 7:1 against the dark card backgrounds (minimum 4.5:1).
Signed changes keep their `+`/`−` sign, so meaning does not rely on hue alone.

## How a number gets its role

1. Fixed figures by selector (`METRIC_ROLE_SELECTORS`), e.g. `#coin-price`, home KPI cards, the
   Referral page rate levels (Direct orange, Second level blue, Third level green), and the
   Airdrops status tiles, which match their dots (delivering orange, awaiting blue, closed green).
2. Otherwise its label: the element before it, its group's first child, the card's label, or its
   table column header, matched against `METRIC_ROLE_WORDS` (meaning words first). Count words
   apply only to whole numbers: "Referral bonus 0.2 SOL" is an amount, "Referrals 3" a count.
3. Otherwise its own words and value: "MC $18" is market cap, `%` is violet, whole numbers below
   100,000 are counts (blue), everything else is an amount (gold).

Where: the figure selectors in `metric-selectors.js` (`metricSelector`), plus generic places
(`numericAccentSelector`: table cells, `dd`, KPI/stat/summary/total/amount/value elements, pop-up
`strong`). Generic places are coloured only when their text is a number and the page left it in
plain text colour, so components with their own colours (the Rewards overview board) keep them.
Opt an element out with `data-metric-accent-off`.
