import { PublicKey, Transaction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';

export const MAX_LAUNCH_TRANSACTION_BYTES = 1232;
export const WALLET_NETWORK_FEE_HEADROOM = 56;
export function attachLaunchStepReviews(plan,summary) {
  for(const step of plan.steps)step.transaction.fundedLaunchSummary={...summary,stepKind:step.kind};
}
export function buildMintRouterInitializeInstruction() {
  throw new Error('V2 mint-router initialization is retired. Use the verified V3 launch path.');
}

function isOversized(error) { return /Transaction too large|offset.*out of range|encoding overruns Uint8Array/i.test(String(error?.message)); }
function serializedLength(transaction) {
  try { return transaction.serialize({ requireAllSignatures: false, verifySignatures: false }).length; }
  catch (error) {
    if (isOversized(error)) return Infinity;
    throw error;
  }
}

export function buildPumpLaunchPlan({ payer, mint, blockhash, launchInstructions, burnInstruction = null, mintRouterInstruction = null, reserveInstructions = [], lookupTable = null, walletFeeHeadroom = 0 }) {
  if(!Number.isSafeInteger(walletFeeHeadroom)||walletFeeHeadroom<0||walletFeeHeadroom>64)throw Error('Invalid wallet network-fee space allowance.');
  const maxBytes=MAX_LAUNCH_TRANSACTION_BYTES-walletFeeHeadroom;
  const prepare = (instructions, kind) => {
    const transaction = new Transaction().add(...instructions);
    transaction.recentBlockhash = blockhash;
    transaction.feePayer = payer;
    try { transaction.partialSign(mint); }
    catch (error) { if (isOversized(error)) return { kind, transaction, bytes: Infinity }; throw error; }
    return { kind, transaction, bytes: serializedLength(transaction) };
  };
  const pumpInstructions = [...launchInstructions, ...(burnInstruction ? [burnInstruction] : [])];
  if (reserveInstructions.length) {
    if (!lookupTable?.isActive?.()) throw new Error('Verified Solana launch reserve lookup table is unavailable. No coin was created.');
    const instructions = [...pumpInstructions, ...reserveInstructions];
    const compile = items => {
      const message = new TransactionMessage({ payerKey:new PublicKey(payer), recentBlockhash:blockhash, instructions:items }).compileToV0Message([lookupTable]);
      if (!message.addressTableLookups.some(row => row.accountKey.equals(lookupTable.key))) throw new Error('Launch reserve lookup table did not compress this transaction.');
      const transaction = new VersionedTransaction(message);
      let bytes;
      try { transaction.sign([mint]); bytes = transaction.serialize().length; }
      catch (error) { if (!isOversized(error)) throw error; bytes = Infinity; }
      return { kind:'launch', transaction, bytes };
    };
    const combined = compile([...(mintRouterInstruction ? [mintRouterInstruction] : []), ...instructions]);
    if (combined.bytes <= maxBytes) return { steps:[combined], mintRouterSeparate:false, reserveAtomic:true };
    const launch = compile(instructions);
    const bytes = launch.bytes;
    if (bytes > maxBytes) throw new Error(`Atomic community reserve transaction is ${bytes} bytes, above Solana's limit with the wallet network-fee allowance. Shorten the coin name or select Standard; no coin was created.`);
    const steps = [];
    if (mintRouterInstruction) {
      const initialize = prepare([mintRouterInstruction], 'initialize-mint-router');
      if (initialize.bytes > maxBytes) throw new Error('Mint router initialization exceeds Solana’s size limit.');
      steps.push(initialize);
    }
    steps.push(launch);
    return { steps, mintRouterSeparate:Boolean(mintRouterInstruction), reserveAtomic:true };
  }
  const combined = prepare([...(mintRouterInstruction ? [mintRouterInstruction] : []), ...pumpInstructions], 'launch');
  if (combined.bytes <= maxBytes) return { steps: [combined], mintRouterSeparate: false };
  if (mintRouterInstruction) {
    const initialize = prepare([mintRouterInstruction], 'initialize-mint-router');
    const launch = prepare(pumpInstructions, 'launch');
    if (initialize.bytes <= maxBytes && launch.bytes <= maxBytes) {
      return { steps: [initialize, launch], mintRouterSeparate: true };
    }
  }
  throw new Error('Pump launch exceeds Solana’s transaction size limit. Set the creator buy to zero or choose Standard; no launch transaction was signed.');
}
