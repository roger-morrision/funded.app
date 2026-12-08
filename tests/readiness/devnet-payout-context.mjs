import {createHash} from 'node:crypto';
import {Keypair,PublicKey} from '@solana/web3.js';

// Self-contained offline ProgramData bank. It exercises the real loader codecs
// and hash checks without borrowing a Mainnet binary or contacting an RPC.
export function devnetPayoutContext(){
 const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;
 const program=key(1),mint=key(3),authority=key(33),slot=600;
 const loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
 const programData=PublicKey.findProgramAddressSync([program.toBuffer()],loader)[0];
 const body=Buffer.concat([Buffer.alloc(45),Buffer.from('offline-devnet-reward-program-fixture')]);
 body.writeUInt32LE(3);body.writeBigUInt64LE(1n,4);body[12]=1;key(34).toBuffer().copy(body,13);
 const programBytes=Buffer.alloc(36);programBytes.writeUInt32LE(2);programData.toBuffer().copy(programBytes,4);
 const rows=new Map([[String(program),{owner:loader,data:programBytes,executable:true,lamports:10000000}],
  [String(programData),{owner:loader,data:body,executable:false,lamports:10000000}]]);
 const read=async(address,config)=>{
  const value=rows.get(String(address));if(!value)return null;
  const slice=config?.dataSlice,data=slice?value.data.subarray(slice.offset,slice.offset+slice.length):value.data;
  return{...value,data:Buffer.from(data)};
 };
 return{expected:{programId:program,mint,authority},market:{slot},release:{programDataSha256:createHash('sha256').update(body).digest('hex')},
  connection:{getAccountInfo:read,getAccountInfoAndContext:async(address,config)=>({context:{slot},value:await read(address,config)})}};
}
