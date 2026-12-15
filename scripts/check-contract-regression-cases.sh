#!/usr/bin/env bash
set -euo pipefail

# Offline VM qualification only; no candidate selection or release admission.
: "${FUNDED_ROUTER_TEST_SO:?Set the compiled bytecode to exercise}"
case "${1:-}" in
  mainnet) features=mainnet-v3-program ;;
  devnet) features=devnet-v3-program,configurable-rich-assets ;;
  *) echo 'Usage: check-contract-regression-cases.sh mainnet|devnet' >&2; exit 1 ;;
esac
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root/contracts/funded-fee-router"
result="$(mktemp -t funded-contract-regression.XXXXXXXX)"
trap 'rm -f -- "$result"' EXIT
export CARGO_TERM_COLOR=never
run_case() {
  local target="$1" name="$2"
  cargo test --locked -p funded-fee-router --features "$features" --test "$target" "$name" \
    -- --exact --format pretty 2>&1 | tee "$result"
  # Cargo succeeds when a stale filter selects zero tests or an ignored test.
  # Require both this named case and a one-case, non-skipped success summary.
  grep -Fxq "test $name ... ok" "$result"
  grep -Eq '^test result: ok\. 1 passed; 0 failed; 0 ignored;' "$result"
}
run_case rich_assets unsupported_markets_and_forged_mints_roll_back_configuration
run_case rich_assets paired_rounding::paired_tiny_claims_retain_dust_release_catchup_and_reject_transfer_fees_atomically
if [[ "$1" == mainnet ]]; then
  run_case protocol_guard operations_review_delay::native_collection_preserves_carried_dust_without_recollecting_it
fi
echo 'Passed named schema and carry VM regressions. No release approval was granted.'
