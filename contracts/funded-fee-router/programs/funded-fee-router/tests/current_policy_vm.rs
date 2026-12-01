//! Task-only offline execution of the exact candidate against public Devnet state.
//! Signature verification is disabled only inside this VM; no wallet keys or RPC writes.
use anchor_lang::{prelude::Pubkey, AccountDeserialize, solana_program::instruction::{Instruction, AccountMeta}};
use funded_fee_router::MintAgencyPolicyV3;
use litesvm::LiteSVM;
use serde_json::Value;
use solana_message_lite::{Message,VersionedMessage,AddressLookupTableAccount,v0};
use solana_transaction_lite::versioned::VersionedTransaction;
use std::{str::FromStr,path::PathBuf};
fn pk(s:&str)->Pubkey{Pubkey::from_str(s).unwrap()}
fn hex(s:&str)->Vec<u8>{s.as_bytes().chunks_exact(2).map(|c|u8::from_str_radix(std::str::from_utf8(c).unwrap(),16).unwrap()).collect()}
fn amount(svm:&LiteSVM,key:Pubkey,offset:usize)->u64{u64::from_le_bytes(svm.get_account(&key).unwrap().data[offset..offset+8].try_into().unwrap())}
#[test]
fn actual_current_policy_purchase_burn_and_replay(){
 let path=PathBuf::from(std::env::var("FUNDED_CURRENT_POLICY_FIXTURE").expect("explicit public fixture"));
 let f:Value=serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();let directory=path.parent().unwrap();
 let key=|field:&str|pk(f[field].as_str().unwrap());let program=key("programId");assert_eq!(program,funded_fee_router::id());
 let mut svm=LiteSVM::new().with_sigverify(false).with_blockhash_check(false).with_transaction_history(0);
 for a in f["accounts"].as_array().unwrap(){
  if a["executable"].as_bool().unwrap(){continue;}
  svm.set_account(pk(a["address"].as_str().unwrap()),solana_account::Account{lamports:a["lamports"].as_u64().unwrap(),data:hex(a["dataHex"].as_str().unwrap()),owner:pk(a["owner"].as_str().unwrap()),executable:false,rent_epoch:0}).unwrap();
 }
 for external in f["programs"].as_array().unwrap(){
  let bytes=std::fs::read(directory.join(external["file"].as_str().unwrap())).unwrap();
  let hash=solana_sha256_hasher::hashv(&[&bytes]).to_bytes().iter().map(|b|format!("{b:02x}")).collect::<String>();
  assert_eq!(hash,external["sha256"].as_str().unwrap());svm.add_program(pk(external["address"].as_str().unwrap()),&bytes).unwrap();
 }
 let candidate=std::fs::read(std::env::var("FUNDED_ROUTER_TEST_SO").expect("exact candidate ELF")).unwrap();
 svm.add_program(program,&candidate).unwrap();
 let instructions=f["instructions"].as_array().unwrap().iter().map(|ix|Instruction{program_id:pk(ix["programId"].as_str().unwrap()),data:hex(ix["dataHex"].as_str().unwrap()),accounts:ix["keys"].as_array().unwrap().iter().map(|k|AccountMeta{pubkey:pk(k["pubkey"].as_str().unwrap()),is_signer:k["isSigner"].as_bool().unwrap(),is_writable:k["isWritable"].as_bool().unwrap()}).collect()}).collect::<Vec<_>>();
 let payer=key("authority");let signer=key("priceSigner");
 let base_message=Message::new_with_blockhash(&instructions,Some(&payer),&svm.latest_blockhash());
 let addresses=base_message.account_keys.iter().filter(|k|**k!=payer&&**k!=signer).copied().collect::<Vec<_>>();
 let alt=Pubkey::new_unique();let mut table=vec![0;56];table[..4].copy_from_slice(&1u32.to_le_bytes());table[4..12].copy_from_slice(&u64::MAX.to_le_bytes());
 for address in &addresses{table.extend_from_slice(address.as_ref());}
 svm.set_account(alt,solana_account::Account{lamports:10_000_000,data:table,owner:pk("AddressLookupTab1e1111111111111111111111111"),executable:false,rent_epoch:0}).unwrap();
 let message=VersionedMessage::V0(v0::Message::try_compile(&payer,&instructions,&[AddressLookupTableAccount{key:alt,addresses}],svm.latest_blockhash()).unwrap());
 let transaction=VersionedTransaction{signatures:vec![Default::default();message.header().num_required_signatures as usize],message};
 assert!(1+64*transaction.signatures.len()+transaction.message.serialize().len()<=1232);
 let vault=key("vault");let mint=key("boughtMint");let ata=key("ata");let policy=key("policy");let receipt=key("receipt");
 let vault_before=svm.get_account(&vault).unwrap().lamports;let supply_before=amount(&svm,mint,36);
 let ata_before=svm.get_account(&ata).filter(|a|a.data.len()>=72).map_or(0,|a|u64::from_le_bytes(a.data[64..72].try_into().unwrap()));
 let before=MintAgencyPolicyV3::try_deserialize(&mut &svm.get_account(&policy).unwrap().data[..]).unwrap();
 let result=svm.send_transaction(transaction.clone()).unwrap_or_else(|e|panic!("actual snapshot candidate execution failed: {:?}; logs={:?}",e.err,e.meta.logs.iter().rev().take(10).collect::<Vec<_>>()));
 let spent=vault_before-svm.get_account(&vault).unwrap().lamports;let burned=supply_before-amount(&svm,mint,36);
 assert!(spent>0&&spent<=f["quote"].as_str().unwrap().parse::<u64>().unwrap());
 assert!(burned>=f["minimum"].as_str().unwrap().parse::<u64>().unwrap());assert_eq!(amount(&svm,ata,64),ata_before);
 assert!(svm.get_account(&payer).unwrap().lamports>=3_000_000_000);
 let saved=svm.get_account(&receipt).unwrap();assert_eq!(saved.owner,program);assert_eq!(saved.data.len(),209);
 assert_eq!(u64::from_le_bytes(saved.data[136..144].try_into().unwrap()),spent);assert_eq!(u64::from_le_bytes(saved.data[144..152].try_into().unwrap()),burned);
 let after=MintAgencyPolicyV3::try_deserialize(&mut &svm.get_account(&policy).unwrap().data[..]).unwrap();let category=f["category"].as_u64().unwrap() as usize;
 assert_eq!(after.config_revision,before.config_revision);assert_eq!(after.config_revision,4);assert_eq!(after.protocol_units,before.protocol_units);assert_eq!(after.paid_lamports,before.paid_lamports);assert_eq!(after.settled_lamports,before.settled_lamports);
 for i in 0..8{assert_eq!(after.withdrawn_lamports[i],before.withdrawn_lamports[i]+if i==category{spent}else{0});}
 if category==7{let agent=f["agent"].as_u64().unwrap() as usize;assert_eq!(after.agent_spent[agent],before.agent_spent[agent]+spent);assert_eq!(after.completed_agents,before.completed_agents|(1<<agent));}
 let final_policy=svm.get_account(&policy).unwrap();let final_vault=svm.get_account(&vault).unwrap();
 let duplicate=svm.send_transaction(transaction).expect_err("receipt replay must fail with history checking disabled");
 assert!(!format!("{duplicate:?}").contains("AlreadyProcessed"));
 assert_eq!(svm.get_account(&policy).unwrap(),final_policy);assert_eq!(svm.get_account(&vault).unwrap(),final_vault);
 println!("ACTUAL_CURRENT_POLICY_VM category={category} revision={} asset_revision={} spent={spent} burned={burned} compute_units={} replay_rejected=true source_slot={}",after.config_revision,f["assetRevision"],result.compute_units_consumed,f["slot"]);
}
