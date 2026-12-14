// Read actual private PG archives before destroying native receipt evidence.
// Returned facts are not signing, transport, ownership or proof capabilities.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requireOwnedCustodyReservationRepository} from './postgres-store.mjs';
import {custodyAliasKey} from './custody-identities.mjs';
import {decodeCustodyWire,custodyHash} from './custody-native-costs.mjs';
export async function requireCustodyRetainedArchives({store,request,economicAliases}){
 const repository=requireOwnedCustodyReservationRepository(store);assert(Array.isArray(economicAliases)&&economicAliases.length>0&&economicAliases.length<=4&&new Set(economicAliases).size===economicAliases.length,'Exact bounded native archive associations required.');const result=[];
 for(const economicAlias of economicAliases){
  const row=await repository.read({genesisHash:request.genesisHash,authority:request.authority,aliasKey:custodyAliasKey(request,economicAlias),reservationId:custodyHash({domain:'missing-custody-archive'})});
  assert(row?.original&&row.terminal?.outcome==='succeeded'&&row.quote.economicAliases?.includes(economicAlias),'Actual retained successful custody original required before receipt destruction.');
  for(const f of ['genesisHash','authority','generationId','generationIdentityDigest'])assert.equal(row.request[f],request[f],'Retained original belongs to another custody generation.');
  const wire=decodeCustodyWire(row.original.transactionBase64),terminal=row.terminal;
  assert(wire.messageHash===row.messageHash&&wire.wireHash===row.original.wireHash&&wire.signatures.length===wire.requiredSigners.length&&same(wire.signatures,row.original.signatures),'Retained archive signature/message differs.');
  assert(terminal.messageHash===row.messageHash&&terminal.wireHash===wire.wireHash&&terminal.signature===wire.signatures[0].signature&&terminal.quoteHash===custodyHash(row.quote)&&Number.isSafeInteger(terminal.transactionSlot)&&terminal.transactionSlot>0,'Retained native terminal differs from full original.');
  result.push({economicAlias,reservationId:row.reservationId,messageHash:row.messageHash,wireHash:wire.wireHash,signature:terminal.signature,transactionSlot:terminal.transactionSlot,terminalProofHash:terminal.proofHash});
 }
 return result;
}
