import {createHash} from 'node:crypto';
import {PublicKey,VersionedMessage} from '@solana/web3.js';
import nacl from 'tweetnacl';
import {protocolGrossUnits} from '../mint-router-v3.js';
import {refuseSelectedLegacySigner} from './custody-legacy-signer-boundary.mjs';

// Audit F-06: the router authority co-signs `initialize_protected_mint_v3`, so a
// creator cannot register a policy with protocol units the platform did not
// publish. The server signs only a transaction whose only use of the authority
// is that one reviewed instruction.
const DISCRIMINATOR=createHash('sha256').update('global:initialize_protected_mint_v3').digest().subarray(0,8);
const DIRECTED_UNITS=8_000_000;
const reject=reason=>Object.assign(new Error(`Launch co-signature refused: ${reason}.`),{status:422});

export function reviewLaunchRouterMessage({messageBytes,programId,authority,mint,protocolSplit}) {
  let message;
  try{message=VersionedMessage.deserialize(Uint8Array.from(messageBytes));}catch{throw reject('the message is not a Solana transaction message');}
  const keys=message.staticAccountKeys,program=new PublicKey(programId),authorityKey=new PublicKey(authority),mintKey=new PublicKey(mint);
  const required=message.header.numRequiredSignatures;
  const authorityIndex=keys.findIndex(key=>key.equals(authorityKey));
  if(authorityIndex<1||authorityIndex>=required)throw reject('the router authority is not a required non-payer signer');
  const instructions=message.compiledInstructions;
  const using=instructions.filter(ix=>ix.accountKeyIndexes.includes(authorityIndex)||ix.programIdIndex===authorityIndex);
  if(using.length!==1)throw reject('the router authority must be used by exactly one instruction');
  const [ix]=using;
  if(!keys[ix.programIdIndex].equals(program))throw reject('the instruction does not belong to the configured router program');
  const data=Buffer.from(ix.data);
  if(data.length!==44||!data.subarray(0,8).equals(DISCRIMINATOR))throw reject('the instruction is not initialize_protected_mint_v3');
  const account=index=>keys[ix.accountKeyIndexes[index]];
  if(ix.accountKeyIndexes.length<7||!account(0)?.equals(authorityKey)||!account(2)?.equals(mintKey))throw reject('the instruction accounts do not match the launch');
  if(!account(1)?.equals(keys[0]))throw reject('the creator must be the fee payer');
  const expected=protocolGrossUnits(protocolSplit);
  for(let index=0;index<6;index++)
    if(data.readUInt32LE(8+index*4)!==expected[index])throw reject('the protocol units differ from the published fee policy');
  const directed=[0,1,2].reduce((sum,index)=>sum+data.readUInt32LE(32+index*4),0);
  if(directed!==DIRECTED_UNITS)throw reject('the directed units do not total 80%');
  return {authorityIndex};
}

export async function cosignLaunchRouter(options) {
  refuseSelectedLegacySigner();
  const {messageBase64,mint,programId,protocolSplit,signer}=options;
  if(!signer?.publicKey)throw Object.assign(new Error('The router authority signer is unavailable.'),{status:503});
  const messageBytes=Buffer.from(String(messageBase64||''),'base64');
  if(!messageBytes.length||messageBytes.length>1232)throw reject('the message size is invalid');
  const versioned=messageBytes[0]>=0x80;
  const authority=signer.publicKey.toBase58?signer.publicKey.toBase58():String(signer.publicKey);
  reviewLaunchRouterMessage({messageBytes,programId,authority,mint,protocolSplit});
  const signature=typeof signer.remoteSign==='function'
    ?Buffer.from(await signer.remoteSign(messageBytes,versioned?'v0':'legacy'))
    :Buffer.from(nacl.sign.detached(messageBytes,signer.secretKey));
  if(signature.length!==64||!nacl.sign.detached.verify(messageBytes,signature,new PublicKey(authority).toBytes()))
    throw Object.assign(new Error('The router authority signature is invalid.'),{status:502});
  return {authority,signature:signature.toString('base64')};
}
