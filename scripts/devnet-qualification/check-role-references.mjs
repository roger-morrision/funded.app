// This private workstation check performs no transport, signing or file writes.
// Local paths are fixed here. A supplied manifest cannot redirect credential reads.
import assert from 'node:assert/strict';
import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { verifyRoleIdentity } from './identity.mjs';

try {
  const {authority,keeper,referralVault,priceSigner} = JSON.parse(readFileSync(0,'utf8'));
  const refs = JSON.parse(readFileSync('.secrets/devnet-candidate-20261215/role-references.json','utf8'));
  const identities = {};
  for(const [role,expected,record,variable,file] of [
    ['authority',authority,refs.primary[0],'FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE','funded-router-authority-secret-key'],
    ['keeper',keeper,refs.primary[1],'SOLANA_KEEPER_SECRET_KEY_FILE','solana-keeper-secret-key'],
    ['referral',referralVault,refs.primary[2],'SOLANA_REFERRAL_PAYOUT_SECRET_KEY_FILE','solana-referral-payout-secret-key'],
    ['price',priceSigner,refs.price[0],'PRICE_SIGNER_KEY_FILE','price-signer-devnet/key.json']
  ]) {
    const path = '.secrets/' + file;
    assert(record.name === variable && record.source === path && record.publicKey === expected);
    assert(record.fileMode === '0400' && record.readOnly === true && record.proposedLinuxPath === '/run/devnet-private/' + role + '-key');
    const metadata = lstatSync(path);
    assert(metadata.isFile() && !metadata.isSymbolicLink() && metadata.nlink === 1 && metadata.size > 0 && metadata.size <= 4096);
    assert(realpathSync.native(path) === realpathSync.native('.') + resolve(path).slice(resolve('.').length));
    assert(verifyRoleIdentity(readFileSync(path),expected));
    identities[role] = {matched:true, publicIdentitySha256:createHash('sha256').update(expected).digest('hex')};
  }
  console.log(JSON.stringify(identities));
} catch {
  // Never include failed values, file paths, stack frames or parser diagnostics.
  console.error('One or more local Devnet role references were not verified.');
  process.exitCode = 1;
}
