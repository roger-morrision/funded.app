// API composition only: readonly identity client, never a custody writer.
import {createReferralAuth} from './referral-auth.mjs';
import {createWalletReferralClient} from './wallet-referral-client.mjs';
export function createAppWalletReferralAuth({store,generation,policy,env=process.env}){
 const walletReferralClient=policy?.version===3&&env.FUNDED_WALLET_IDENTITY_URL?createWalletReferralClient({store,generation}):null;
 return{walletReferralClient,referralAuth:createReferralAuth(store,{walletReferralClient,requireWalletReferralIdentity:policy?.version===3})};
}
