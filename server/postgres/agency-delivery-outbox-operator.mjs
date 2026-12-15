// Optional operator-only text contract. No connection, execution or default
// profile selection occurs here. The operator must verify the bound target with
// assertDevnetPostgresOperatorIsolation on the SAME client and transaction before
// executing this one statement; a rendered binding itself grants no authority.
import assert from 'node:assert/strict';
import {requireDevnetGenerationIsolation,requireDevnetGenerationCurrentPolicy} from '../devnet-generation-policy.mjs';
const quoted=value=>{assert(typeof value==='string'&&/^[a-z][a-z0-9_]{2,62}$/.test(value),'Strict custody writer SQL identifier required.');return '"'+value+'"';};
export function renderAgencyDeliveryOutboxOperatorSQL(policy){
 assert(arguments.length===1,'Exact policy argument required; operator target overrides forbidden.');
 const isolation=requireDevnetGenerationIsolation(policy);requireDevnetGenerationCurrentPolicy(policy);
 const binding=Object.freeze({databaseName:policy.generation.storage.databaseName,databaseServerIdentitySha256:policy.generation.storage.databaseServerIdentitySha256,
  ownerRole:isolation.ownerRole,provisionerRole:isolation.provisionerRole,custodyWriterRole:isolation.custodyWriterRole});
 const sql='GRANT SELECT (account_id,event_id,payload,status,result) ON TABLE public.x_post_outbox TO '+quoted(binding.custodyWriterRole)+';';
 return Object.freeze({sql,binding});
}
