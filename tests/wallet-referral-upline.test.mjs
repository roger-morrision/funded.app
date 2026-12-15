import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {createWalletReferralChallenge,walletReferralSignIn,verifyWalletReferralProof} from '../server/wallet-referral-proof.mjs';
import {resolveWalletReferralUpline} from '../server/wallet-referral-upline.mjs';

const origin='https://funded.vip',binding={generationId:'devnet-upline-qa',generationIdentityDigest:'a'.repeat(64)};
function fixture(){
 const now=Date.parse('2026-12-15T06:00:00Z'),pairs=Array.from({length:4},(_,i)=>nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(i+31)));
 const wallets=pairs.map(p=>bs58.encode(p.publicKey)),codes=wallets.map((_,i)=>'FND-'+String(i+1).padStart(12,'0')),rows=new Map();
 for(let i=3;i>=0;i--){
  const createdAt=now+(3-i)*1000,challenge=createWalletReferralChallenge({kind:'siws',origin,...binding,code:i===3?null:codes[i+1],inviterWallet:i===3?null:wallets[i+1],source:i===3?null:'direct',createdAt});
  const c=walletReferralSignIn(challenge),s=c.input,message=Buffer.from(`${s.domain} wants you to sign in with your Solana account:\n${wallets[i]}\n\n${s.statement}\n\nURI: ${s.uri}\nVersion: ${s.version}\nChain ID: ${s.chainId}\nNonce: ${s.nonce}\nIssued At: ${s.issuedAt}\nExpiration Time: ${s.expirationTime}`);
  const proof={challengeId:c.challengeId,kind:'siws',wallet:wallets[i],signedMessage:message.toString('base64'),signature:bs58.encode(nacl.sign.detached(message,pairs[i].secretKey)),signatureType:'ed25519'};
  const facts=verifyWalletReferralProof({challenge,input:proof,binding,origin,now:createdAt+1});assert(facts);
  const date=new Date(createdAt+1).toISOString(),registration={wallet:wallets[i],code:codes[i],createdAt:date,generationBinding:binding,walletCommitmentHash:facts.walletCommitmentHash};
  rows.set(wallets[i],{registration,codeRecord:structuredClone(registration),attribution:{wallet:wallets[i],inviterWallet:challenge.inviterWallet,inviterCode:challenge.code,source:challenge.source,capturedAt:date,lock:'first-touch',status:'active',lockedNone:challenge.code===null,generationBinding:binding,walletCommitmentHash:facts.walletCommitmentHash},challenge,redemption:{...facts,redeemedAt:date,proof}});
 }
 const input={binding,wallet:wallets[0],qualifiedAtMs:now+10000,lookup:async wallet=>structuredClone(rows.get(wallet)??null)};
 return {rows,wallets,codes,now,input};
}
test('private referral snapshot reproves three first-touch parents and the original signed redemption',async()=>{
 const f=fixture(),facts=await resolveWalletReferralUpline(f.input);
 assert.deepEqual(facts?.upline,f.wallets.slice(1));assert.equal(facts.status,'frozen');assert.equal(facts.financialAdmission,false);
 assert.equal(facts.relations.length,4);assert.match(facts.snapshotHash,/^[a-f0-9]{64}$/);
 const original=facts.snapshotHash;f.rows.get(f.wallets[0]).registration.code='FND-123456789012';
 await assert.rejects(resolveWalletReferralUpline(f.input));assert.equal(facts.snapshotHash,original);
});
test('referral cutoff distinguishes an unregistered wallet from a proven no-referral identity',async()=>{
 const f=fixture();
 const missing=await resolveWalletReferralUpline({...f.input,wallet:bs58.encode(nacl.sign.keyPair().publicKey)});
 assert.equal(missing?.status,'unregistered');assert.deepEqual(missing.upline,[]);
 const future=await resolveWalletReferralUpline({...f.input,qualifiedAtMs:f.now+2500});assert.equal(future.status,'unregistered');
 const none=await resolveWalletReferralUpline({...f.input,wallet:f.wallets[3]});assert.equal(none.status,'frozen');assert.deepEqual(none.upline,[]);assert.equal(none.relations[0].lockedNone,true);
});
test('referral snapshots refuse forged proof generation directory and first-touch facts',async()=>{
 const mutations=[r=>r.redemption.proof.signature=bs58.encode(new Uint8Array(64)),r=>r.redemption.walletCommitmentHash='b'.repeat(64),r=>r.challenge.origin='https://other.example',r=>r.registration.generationBinding={...binding,generationIdentityDigest:'b'.repeat(64)},r=>r.codeRecord.wallet='11111111111111111111111111111111',r=>r.attribution.inviterWallet=r.registration.wallet,r=>r.attribution.lockedNone=true,r=>r.attribution.walletCommitmentHash='c'.repeat(64),r=>r.redemption.redeemedAt=new Date(Date.parse(r.redemption.redeemedAt)+1).toISOString()];
 for(const mutate of mutations){const f=fixture(),row=structuredClone(f.rows.get(f.wallets[0]));mutate(row);f.rows.set(f.wallets[0],row);await assert.rejects(resolveWalletReferralUpline(f.input));}
 const f=fixture();f.rows.delete(f.wallets[1]);await assert.rejects(resolveWalletReferralUpline(f.input));
});
test('upline traversal rejects malformed timestamps and impossible parent ordering',async()=>{
 for(const value of [0,1.5,NaN,Infinity]){const f=fixture();await assert.rejects(resolveWalletReferralUpline({...f.input,qualifiedAtMs:value}));}
 const f=fixture();f.rows.get(f.wallets[1]).registration.createdAt='invalid';await assert.rejects(resolveWalletReferralUpline(f.input));
});
