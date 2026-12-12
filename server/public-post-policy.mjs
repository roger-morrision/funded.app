// Admission only: handlers still enforce origin, wallet session, exact receipt,
// and recipient authorization. Network write policy runs before this dispatcher.
export function publicPostAllowed(path, { paths, walletSignedV3 }) {
  return paths.has(path) || walletSignedV3(path)
    || /^\/api\/trade-referrals\/(?:quote|record|claims\/[0-9a-f-]{36}\/[1-3])$/.test(path)
    || /^\/api\/tokens\/[^/]+\/(?:v3-x-claim\/[^/]+\/(?:prepare|verify|execute)|v3-x-claim-batch\/(?:execute|status))$/.test(path)
    || /^\/api\/sol-claims\/[^/]+\/(?:prepare|verify|attest|execute)$/.test(path)
    || /^\/api\/referral-claims\/[^/]+\/(?:verify|execute)$/.test(path)
    || /^\/api\/tokens\/[^/]+\/(?:creator-claim\/(?:prepare|request|settle)|reward-funding\/settle)$/.test(path);
}
