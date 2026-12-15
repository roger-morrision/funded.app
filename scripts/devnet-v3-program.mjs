import {PublicKey} from '@solana/web3.js';

const supported=new Set([
 '9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',
 '9H1r2nTZs6gQaheYTMaBWpH12JX6dCFj2Rvxg7Lno2Sm',
]);

// Operator tools choose a current Devnet profile before opening key material.
// No default program or legacy generic environment field selects the target.
export function requireDevnetV3Program(env){
 const value=String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID||'').trim();
 if(!value)throw Error('FUNDED_V3_FEE_ROUTER_PROGRAM_ID is required.');
 if(!supported.has(value))throw Error('An explicit supported V3 Devnet program is required.');
 return new PublicKey(value);
}
