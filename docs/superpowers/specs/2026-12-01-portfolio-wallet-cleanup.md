# Portfolio and Wallet UI cleanup

Apply the Rewards page's compact presentation to Portfolio, public Wallet activity, and connected-wallet Profile using existing JavaScript modules, CSS and native disclosures.

Approved approach: extend the existing components and theme with progressive disclosure, as selected in the scope confirmation. A separate redesign would add new navigation and styling choices beyond the request.

Portfolio leads with estimated holdings value, refresh and compact token rows. Keep balance and value visible, remove the always-unavailable per-token P&L column, and place matched-trade estimates and calculation coverage in a keyboard-accessible disclosure. Keep creator tools and referrals available beneath expandable sections.

Wallet leads with identity and SOL balance. Keep secondary metrics in a disclosure and activity filters in an expandable toolbar with the active filter visible when collapsed. Preserve Activity, Holdings and Created navigation, copy address, follow, Explorer and profile actions.

Profile keeps connection and account controls first, with advanced information progressively disclosed. Preserve the current visual theme and all account behavior.

Unknown values remain unavailable. Preserve partial-coverage labels, exact amounts, displayed-wallet scope, focus behavior and existing event handlers. Verify connected, disconnected, loading, unavailable and wallet-change states, keyboard navigation, and 320/390/900/1280px layouts. No transaction or payout behavior changes.
