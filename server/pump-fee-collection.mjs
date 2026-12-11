import { NATIVE_MINT, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { getPumpProgram, creatorVaultPda } from '@pump-fun/pump-sdk';
import { PUMP_AMM_SDK, coinCreatorVaultAuthorityPda, coinCreatorVaultAtaPda } from '@pump-fun/pump-swap-sdk';

export function buildNativeCreatorFeeCollectionInstruction(router) {
  return getPumpProgram(null).methods.collectCreatorFeeV2()
    .accountsPartial({creator:router,quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID,
      creatorVault:creatorVaultPda(router)}).instruction();
}

// PumpSwap's ordinary collection deposits wSOL in the creator's ATA. A mint
// router PDA cannot sign to unwrap that ATA. Transfer the AMM fees to Pump's
// creator vault first; Pump's collection then pays native SOL to the router.
export async function buildMintCreatorFeeCollectionInstructions({ connection, router, keeper }) {
  // The online SDK may prepend an ATA create or append an AMM collection.
  // Build the native-SOL Pump instruction explicitly; array position is not ABI.
  const collect = await buildNativeCreatorFeeCollectionInstruction(router);
  const ammVault = coinCreatorVaultAtaPda(coinCreatorVaultAuthorityPda(router), NATIVE_MINT, TOKEN_PROGRAM_ID);
  let ammAmount = 0n;
  try { ammAmount = BigInt((await connection.getTokenAccountBalance(ammVault, 'confirmed')).value.amount); }
  catch (error) { if (!/could not find account|invalid param|account not found/i.test(String(error.message || error))) throw error; }
  if (ammAmount === 0n) return { instructions:[collect], ammVault:ammVault.toBase58(), ammAccruedLamports:'0' };
  const transfer = await PUMP_AMM_SDK.transferCreatorFeesToPumpV2Instruction({
    payer:keeper, coinCreator:router, quoteMint:NATIVE_MINT, quoteTokenProgram:TOKEN_PROGRAM_ID,
  });
  return { instructions:[transfer, collect], ammVault:ammVault.toBase58(), ammAccruedLamports:String(ammAmount) };
}
