// New Standard launches pin operator-approved terms independently of creator consent.
// The owning launch service policy pins the deployment, generation and file bytes.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {newLaunchAgencySelection,MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {validateAgencyRules} from '../config/agency-rules.js';
import {agencyProtocolUnits,agencyProtocolSplit,decodeAgencyConfigV3,decodeAgencyPolicyV3} from '../agency-mint-router-v3.js';

export function requireStandardAgencyPolicy(value){
 const {revision,promotionRecipient}=value||{};
 assert(typeof revision==='string'&&/^[1-9]\d{0,19}$/.test(revision)&&BigInt(revision)<=0xffffffffffffffffn,'Canonical Standard agency revision required.');
 assert(typeof promotionRecipient==='string'&&String(new PublicKey(promotionRecipient))===promotionRecipient&&promotionRecipient!==String(PublicKey.default),'Canonical Standard agency recipient required.');
 const expected={revision,promotionRecipient,protocolUnits:agencyProtocolUnits(),selectedAgents:newLaunchAgencySelection(),rules:validateAgencyRules(value.rules)};
 assert(same(value,expected),'Pinned Standard agency allocation, selection or rules differ.');
 return expected;
}
export function verifyStandardAgencyTerms(terms,pin){
 const {revision,selectedAgents,protocolUnits}=requireStandardAgencyPolicy(pin);
 assert(same(terms.marketingAgency,{version:MARKETING_AGENCY_POLICY.version,configRevision:revision,selectedAgents})
  &&same(terms.protocolSplit,agencyProtocolSplit(protocolUnits)),'Creator terms differ from the pinned Standard agency policy.');
}
function verifySnapshot(snapshot,pin){
 assert(same(snapshot.protocolUnits,pin.protocolUnits)&&snapshot.promotionRecipient===pin.promotionRecipient
  &&same(snapshot.rules,{...pin.rules,source:'on-chain-snapshot'}),'Native Standard agency allocation, recipient or rules differ.');
}
export function verifyStandardAgencyConfig(account,programId,pin){
 requireStandardAgencyPolicy(pin);
 const snapshot=decodeAgencyConfigV3(account,programId);
 assert(snapshot.revision===pin.revision,'Native Standard agency configuration revision differs.');
 verifySnapshot(snapshot,pin);
}
export function verifyStandardAgencyMint(account,terms,pin){
 verifyStandardAgencyTerms(terms,pin);
 const policy=decodeAgencyPolicyV3(account,{programId:terms.feeRouterProgramId,mint:terms.mint,creator:terms.creatorWallet,
  initialAuthority:terms.feeRouterInitialAuthority,shares:terms,protocolUnits:pin.protocolUnits,selectedAgents:pin.selectedAgents});
 assert(account.data.length===663&&String(policy.configRevision)===pin.revision,'Native Standard agency mint layout or revision differs.');
 verifySnapshot(policy,pin);
}
