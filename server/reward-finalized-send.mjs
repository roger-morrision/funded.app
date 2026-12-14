import{PublicKey,Transaction}from'@solana/web3.js';
import bs58 from'bs58';
import{financialProgramAllowed}from'./financial-network.mjs';
import{assertRpcNetwork}from'../solana-network.js';
import{readProgramDataEvidence}from'./program-data-evidence.mjs';
import{signTransaction}from'./transaction-signing.mjs';
import{generationFinancialBoundarySelected}from'./devnet-generation-financial-boundary.mjs';

export async function finalizedSend(connection, transaction, signers, { pollMs = 1000, timeoutMs = 90_000,
  cluster = 'devnet', programId, expectedProgramDataSha256, beforeBroadcast } = {}) {
  // Generation execution needs its separate owned reservation/archive producer.
  // A callback on this legacy transport cannot grant that authority.
  if(generationFinancialBoundarySelected())throw Object.assign(Error('Generation reward transport requires an owned original producer; legacy signing is unavailable.'),{status:503,statusCode:503,code:'DEVNET_GENERATION_REWARD_ORIGINAL_UNSUPPORTED'});
  if (!Array.isArray(signers) || !signers.length) throw new Error('A reward transaction signer is required.');
  if (!financialProgramAllowed(cluster,programId,expectedProgramDataSha256)) throw new Error('Reward program has no reviewed release for this network.');
  await assertRpcNetwork(connection,cluster);
  if (cluster==='mainnet-beta') {
    const evidence=await readProgramDataEvidence(connection,new PublicKey(programId),{cluster});
    if (!evidence.account?.executable || evidence.sha256!==expectedProgramDataSha256?.toLowerCase())
      throw new Error('Reward program does not match the reviewed Mainnet release.');
  }
  const latest = await connection.getLatestBlockhash('finalized');
  const fresh = new Transaction({ feePayer:transaction.feePayer || signers[0].publicKey,
    recentBlockhash:latest.blockhash }).add(...transaction.instructions);
  await signTransaction(fresh, signers);
  const signature = bs58.encode(fresh.signature);
  const wire=fresh.serialize();
  if(beforeBroadcast)await beforeBroadcast({signature,transactionBase64:wire.toString('base64'),blockhash:latest.blockhash,lastValidBlockHeight:latest.lastValidBlockHeight});
  try {
    const submitted = await connection.sendRawTransaction(wire, {
      skipPreflight:false, preflightCommitment:'confirmed', maxRetries:2 });
    if (submitted !== signature) throw new Error('RPC returned a different reward transaction signature.');
  } catch (error) {
    // A transport failure can occur after submission. Reconcile this exact
    // signature; never sign a fresh transaction while its outcome is unknown.
    if (!/429|too many requests|timed? out|fetch failed|network/i.test(String(error?.message || error))) throw error;
  }
  const deadline = Date.now() + timeoutMs;
  let lastRpcError = null;
  while (Date.now() < deadline) {
    try {
      const status = (await connection.getSignatureStatuses([signature], { searchTransactionHistory:true })).value?.[0];
      if (status?.err) throw new Error(`Reward transaction failed: ${JSON.stringify(status.err)}`);
      if (status?.confirmationStatus === 'finalized') return signature;
      const height = await connection.getBlockHeight('finalized');
      if (height > latest.lastValidBlockHeight) break;
      lastRpcError = null;
    } catch (error) {
      if (/Reward transaction failed:/.test(String(error?.message || error))) throw error;
      lastRpcError = error;
    }
    await new Promise(resolveWait => setTimeout(resolveWait, pollMs));
  }
  const finalStatus = await connection.getSignatureStatuses([signature], { searchTransactionHistory:true }).catch(() => null);
  const status = finalStatus?.value?.[0];
  if (status?.err) throw new Error(`Reward transaction failed: ${JSON.stringify(status.err)}`);
  if (status?.confirmationStatus === 'finalized') return signature;
  throw new Error(`Reward transaction ${signature} has no verified finalized receipt; reconcile before retrying.${lastRpcError ? ` Last RPC error: ${String(lastRpcError.message || lastRpcError)}` : ''}`);
}
