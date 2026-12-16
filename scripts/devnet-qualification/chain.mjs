import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { PublicKey, AddressLookupTableAccount, AddressLookupTableProgram } from '@solana/web3.js';
import { GLOBAL_PDA, PUMP_PROGRAM_ID, PUMP_SDK } from '@pump-fun/pump-sdk';
import { CONFIGURED_DEVNET_PROGRAM as program } from '../../configured-devnet-program.js';
import { deriveFeeRouter } from '../../fee-router.js';
import { deriveAgencyConfigV3, decodeAgencyConfigV3, agencyProtocolUnits } from '../../agency-mint-router-v3.js';
import { validateAgencyRules } from '../../config/agency-rules.js';
import { newLaunchAgencySelection } from '../../config/marketing-agency.js';
import { buildCustodyRewardTransaction } from '../../server/custody-native-reward-builders.mjs';
import { priceConfigAddress } from '../../server/buyback-price-signer.mjs';
import { requireStandardAgencyPolicy, verifyStandardAgencyConfig } from '../../server/custody-launch-agency.mjs';
import { digest, genesisHash } from './profile.mjs';

const endpoint = 'https://api.devnet.solana.com';
const methods = new Set(['getGenesisHash','getSlot','getBlock','getMultipleAccounts']);
async function read(method, params = []) {
  assert(methods.has(method) || ['getLatestBlockhash','getMinimumBalanceForRentExemption','getFeeForMessage'].includes(method));
  const response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25000),
    headers: { 'Content-Type':'application/json' }, body: JSON.stringify({ jsonrpc:'2.0', id:1, method, params }) });
  assert.equal(response.status, 200, 'Public Devnet RPC unavailable');
  const reply = await response.json();
  assert(reply.id === 1 && !reply.error && reply.result != null, 'Public Devnet RPC read refused');
  return reply.result;
}

export async function captureDevnet() {
  const pubkey = new PublicKey(program.programId), loader = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
  // The public launch packets pin both the address and the indices consumed
  // by the existing launch compiler. Later append-only extensions are valid.
  const {receipts} = JSON.parse(readFileSync(new URL('../../tests/fixtures/atomic-launch-public-receipts.json',import.meta.url)));
  const tables = receipts.map(row => row.lookupTables[0]);
  const reserveTable = tables[0].key;
  const addresses = [pubkey, PublicKey.findProgramAddressSync([pubkey.toBuffer()],loader)[0], deriveFeeRouter(pubkey).address,
    priceConfigAddress(pubkey), deriveAgencyConfigV3(pubkey).address, reserveTable, GLOBAL_PDA].map(String);
  assert.equal(await read('getGenesisHash'), genesisHash);
  const slot = await read('getSlot', [{commitment:'finalized'}]);
  const block = await read('getBlock', [slot, { commitment:'finalized', transactionDetails:'none', rewards:false }]);
  const {context,value} = await read('getMultipleAccounts', [addresses, {encoding:'base64', commitment:'finalized', minContextSlot:slot}]);
  assert(context.slot >= slot && value.length === addresses.length && value.every(account => account?.data?.[1] === 'base64'));
  const bytes = value.map(row => Buffer.from(row.data[0], 'base64'));
  assert.equal(digest(bytes[1]), program.programDataSha256);
  assert.equal(bytes[2].length, 74);
  assert.equal(bytes[3].length, 40);
  assert.equal(bytes[4].length, 117);
  assert(value[5].owner === String(AddressLookupTableProgram.programId) && value[5].executable === false);
  const table = new AddressLookupTableAccount({key:new PublicKey(reserveTable),state:AddressLookupTableAccount.deserialize(bytes[5])});
  assert(table.isActive() && table.state.lastExtendedSlot < context.slot);
  const entries = table.state.addresses.map(String);
  for (const receipt of tables) {
    assert(receipt.key === reserveTable && receipt.addresses.length > 0);
    assert.deepEqual(entries.slice(0,receipt.addresses.length),receipt.addresses);
  }
  assert(value[6].owner === String(PUMP_PROGRAM_ID) && value[6].executable === false);
  const global = PUMP_SDK.decodeGlobal({...value[6],owner:PUMP_PROGRAM_ID,data:bytes[6]});
  assert(global.createV2Enabled && String(global.tokenTotalSupply) === '1000000000000000');
  const agency = decodeAgencyConfigV3({ ...value[4], owner: new PublicKey(value[4].owner), data: bytes[4] }, pubkey);
  assert.equal(agency.rules.source, 'on-chain-snapshot');
  assert.deepEqual(agency.protocolUnits, agencyProtocolUnits());
  const standardAgency = { revision: agency.revision, promotionRecipient: agency.promotionRecipient,
    protocolUnits: agency.protocolUnits, rules: validateAgencyRules(agency.rules), selectedAgents: newLaunchAgencySelection() };
  requireStandardAgencyPolicy(standardAgency);
  verifyStandardAgencyConfig({ ...value[4], owner: new PublicKey(value[4].owner), data: bytes[4] }, pubkey, standardAgency);
  const snapshot = { genesisHash, slot, block, context, accounts: Object.fromEntries(addresses.map((address,i) => [address,value[i]])) };
  return { snapshot, reserveTable, lookup:{ lastExtendedSlot:table.state.lastExtendedSlot, addresses:entries.length,
    verifiedReceiptIndices:tables.map(row => row.addresses.length) }, baseline: { slot, blockhash: block.blockhash }, standardAgency,
    authority: String(new PublicKey(bytes[2].subarray(41,73))), priceSigner: String(new PublicKey(bytes[3].subarray(8))) };
}

export function replayRead(snapshot, method, params = []) {
  assert(methods.has(method), 'Method is outside the read-only capture');
  if (method === 'getGenesisHash') return snapshot.genesisHash;
  const config = method === 'getSlot' ? params[0] : params[1];
  assert.equal(config?.commitment, 'finalized');
  if (method === 'getSlot') return snapshot.slot;
  if (method === 'getBlock') {
    assert.equal(params[0], snapshot.slot);
    assert.equal(config.transactionDetails, 'none');
    return snapshot.block;
  }
  assert(config.encoding === 'base64' && (config.minContextSlot ?? 0) <= snapshot.context.slot);
  return { context: snapshot.context, value: params[0].map(address => {
    assert(Object.hasOwn(snapshot.accounts, address), 'Account outside the finalized snapshot');
    return snapshot.accounts[address];
  }) };
}

export async function startReplay(snapshot) {
  let refused = '';
  const counts = {};
  const rpc = createServer(async (req,res) => {
    try {
      assert.equal(req.method, 'POST');
      let raw = '';
      for await (const chunk of req) { raw += chunk; assert(raw.length < 16384); }
      const {method,params,id} = JSON.parse(raw);
      let result;
      try { result = replayRead(snapshot,method,params); }
      catch (error) { refused = /^\w{1,48}$/.test(method) ? method.toUpperCase() : 'UNKNOWN'; throw error; }
      counts[method] = (counts[method] ?? 0) + 1;
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({jsonrpc:'2.0',id,result}));
    } catch { refused ||= 'UNKNOWN'; res.writeHead(400); res.end(); }
  });
  rpc.listen(18891, '127.0.0.1');
  await once(rpc,'listening');
  return { counts, assertValid() { if (refused) throw Object.assign(Error('Read outside capture'),{code:'RPC_'+refused}); assert([...methods].every(name => counts[name] > 0)); },
    close() { rpc.closeAllConnections(); rpc.close(); } };
}

// A read-only fee sample, using the same non-mint placeholder and wire shape
// as the Standard intake. There is no signature, simulation or send here.
export async function observePublicCosts({snapshot,authority,reserveTable,publicRoles:{keeper}}) {
  const finalized = {commitment:'finalized'};
  const latest = await read('getLatestBlockhash',[{...finalized,minContextSlot:snapshot.context.slot}]);
  assert(latest.context.slot >= snapshot.context.slot);
  const {blockhash,lastValidBlockHeight} = latest.value;
  const sample = buildCustodyRewardTransaction({kind:'reward-vault-v1',authority,input:{
    cluster:'devnet',programId:program.programId,programDataSha256:program.programDataSha256,mint:reserveTable,blockhash,lastValidBlockHeight
  }});
  const encoded = Buffer.from(sample.compileMessage().serialize()).toString('base64');
  const fee = await read('getFeeForMessage',[encoded,{...finalized,minContextSlot:latest.context.slot}]);
  assert(fee.context.slot >= latest.context.slot);
  const vaultRent = await read('getMinimumBalanceForRentExemption',[73,finalized]);
  const keeperRent = await read('getMinimumBalanceForRentExemption',[0,finalized]);
  const balances = await read('getMultipleAccounts',[[authority,keeper],{...finalized,encoding:'base64',minContextSlot:fee.context.slot}]);
  assert(balances.context.slot >= fee.context.slot);
  assert(balances.value.every(x=>x?.owner==='11111111111111111111111111111111' && x.executable===false && x.data[0]===''));
  const [authorityBalance,keeperBalance] = balances.value.map(account=>account.lamports);
  assert([fee.value,vaultRent,keeperRent,authorityBalance,keeperBalance].every(n=>Number.isSafeInteger(n)&&n>0));
  return {observedSlot:balances.context.slot,unit:'lamports',authorityBalance,keeperBalance,
    vaultRent,vaultFeeSample:fee.value,authorityFloor:3000000000,keeperRentFloor:keeperRent,
    keeperFeeCap:5000,outstandingLiabilitiesVerified:false,availableToSpendVerified:false};
}
