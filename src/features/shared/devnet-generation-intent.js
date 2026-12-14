import {SOLANA_GENESIS} from '../../../solana-network.js';
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const key=value=>typeof value==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const canonical=value=>'{'+Object.keys(value).sort().map(name=>JSON.stringify(name)+':'+JSON.stringify(value[name])).join(',')+'}';
export function generationMintIntentStatement({descriptor,mint,creator,kind,metadataStatementHash}){
 if(descriptor?.version!==1||descriptor.cluster!=='devnet'||typeof descriptor.generationId!=='string'||!hex(descriptor.generationIdentityDigest)||!Number.isSafeInteger(descriptor.baselineSlot)||descriptor.baselineSlot<=0||!key(mint)||!key(creator)||!['protected-v3-launch','plain-pair-launch'].includes(kind)||!hex(metadataStatementHash))throw Error('A valid Devnet generation mint intent is required.');
 const value={version:1,cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,generationId:descriptor.generationId,generationIdentityDigest:descriptor.generationIdentityDigest,mint,creator,kind,metadataStatementHash};
 return 'funded.app devnet generation mint intent v1\n'+canonical(value);
}
export async function createGenerationMintIntent(options){
 if(typeof options.signGenerationIntent!=='function')throw Error('The retained mint key is required to prepare this generation.');
 const bytes=new TextEncoder().encode(generationMintIntentStatement(options)),signature=await options.signGenerationIntent(bytes);
 if(!(signature instanceof Uint8Array)||signature.length!==64)throw Error('The mint possession signature is invalid.');
 return Object.freeze({version:1,generationId:options.descriptor.generationId,generationIdentityDigest:options.descriptor.generationIdentityDigest,kind:options.kind,metadataStatementHash:options.metadataStatementHash,signature:btoa(String.fromCharCode(...signature))});
}
