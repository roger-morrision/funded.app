//! Actual token-program transfers and compiled router carry/dust accounting.
use super::{fixture, send, store};
use anchor_lang::{prelude::Pubkey, AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas,
    solana_program::{instruction::{Instruction, AccountMeta}, system_program}};
use anchor_spl::{associated_token::{get_associated_token_address_with_program_id as ata, spl_associated_token_account},
    token::spl_token, token_2022::spl_token_2022 as spl22};
use spl22::extension::{ExtensionType, StateWithExtensions};
use funded_fee_router::{accounts, instruction, MintAgencyPolicyV3, MintTokenLedgerV3, MintClaimRecordV3};
use solana_signer_lite::Signer;

#[test]
fn paired_tiny_claims_retain_dust_release_catchup_and_reject_transfer_fees_atomically() {
    for (token, bps) in [(spl_token::ID, 0), (spl22::ID, 0), (spl22::ID, 100)] {
        let (mut svm, owner, program_data) = fixture();
        let op=owner.pubkey(); let program=funded_fee_router::id();
        let pda=|seeds:&[&[u8]]|Pubkey::find_program_address(seeds,&program);
        let run=|svm:&mut litesvm::LiteSVM,ix|send(svm,&owner,&[&owner],ix);
        let source=Pubkey::new_unique(); let quote=Pubkey::new_unique();
        let extensions=if token==spl22::ID {vec![ExtensionType::TransferFeeConfig]} else {vec![]};
        let size=ExtensionType::try_calculate_account_len::<spl22::state::Mint>(&extensions).unwrap();
        store(&mut svm,quote,token,vec![0;size]);
        if token==spl22::ID {
            run(&mut svm,spl22::extension::transfer_fee::instruction::initialize_transfer_fee_config(
                &token,&quote,None,None,bps,5_000).unwrap()).unwrap();
        }
        run(&mut svm,spl22::instruction::initialize_mint2(&token,&quote,&op,None,6).unwrap()).unwrap();
        let header=pda(&[funded_fee_router::SEED]).0;
        run(&mut svm,Instruction::new_with_bytes(program,&instruction::Initialize{}.data(),
            accounts::Initialize{authority:op,app_owner:op,router:header,program,program_data,system_program:system_program::ID}.to_account_metas(None))).unwrap();
        let (policy,bump)=pda(&[b"mint-agency-policy-v3",source.as_ref()]);
        let mut bytes=vec![];
        MintAgencyPolicyV3{mint:source,creator:op,authority:op,protocol_units:[500_000,500_000,500_000,500_000,0,0,0],settled_lamports:0,
            paid_lamports:[0;8],withdrawn_lamports:[0;8],directed_units:[8_000_000,0,0],directed_released:[0;3],selected_agents:0,
            agent_spent:[0;3],completed_agents:0,last_promotion_at:0,promotion_sequence:0,promotion_recipient:Pubkey::default(),config_revision:1,bump,
            remainder:[0;8],credit_base:[0;8],directed_ceiling:[0;3],directed_remainder:[0;3],directed_pool_base:0,
            agent_ceiling:[0;3],agent_remainder:[0;3],agent_pool_base:0}.try_serialize(&mut bytes).unwrap();
        store(&mut svm,policy,program,bytes);
        let (ledger,ledger_bump)=pda(&[funded_fee_router::MINT_TOKEN_LEDGER_V3_SEED,source.as_ref(),quote.as_ref()]);
        let router=pda(&[funded_fee_router::MINT_ROUTER_V3_SEED,source.as_ref()]).0;
        let vaults:Vec<_>=(0..8u8).map(|i|pda(&[funded_fee_router::MINT_VAULT_V3_SEED,source.as_ref(),&[i]]).0).collect();
        for wallet in vaults.iter().chain([&router]) {
            run(&mut svm,spl_associated_token_account::instruction::create_associated_token_account_idempotent(&op,wallet,&quote,&token)).unwrap();
        }
        let account=|wallet|ata(&wallet,&quote,&token); let router_token=account(router);
        let mut bytes=vec![];
        MintTokenLedgerV3{mint:source,quote_mint:quote,settled:0,paid:[0;8],withdrawn:[0;8],released:[0;3],bump:ledger_bump,
            remainder:[0;8],directed_ceiling:[0;3],directed_remainder:[0;3],directed_pool_base:0}.try_serialize(&mut bytes).unwrap();
        store(&mut svm,ledger,program,bytes);
        let claim=|id:&[u8;32]|pda(&[funded_fee_router::MINT_TOKEN_CLAIM_V3_SEED,source.as_ref(),quote.as_ref(),id]).0;
        let settle=|id:[u8;32]|{
            let mut metas=accounts::SettleMintTokenV3{authority:op,mint:source,quote_mint:quote,legacy_router:header,policy,ledger,
                router,router_token,claim:claim(&id),token_program:token,system_program:system_program::ID}.to_account_metas(None);
            metas.extend(vaults.iter().map(|v|AccountMeta::new(account(*v),false)));
            Instruction::new_with_bytes(program,&instruction::SettleMintTokenV3{claim_id:id,expected_amount:1}.data(),metas)
        };
        let tracked:Vec<_>=vaults.iter().map(|v|account(*v)).chain([router_token,ledger]).collect();
        let snapshot=|svm:&litesvm::LiteSVM|tracked.iter().map(|key|svm.get_account(key)).collect::<Vec<_>>();
        for call in 1..=20u8 {
            run(&mut svm,spl22::instruction::mint_to(&token,&quote,&router_token,&op,&[],1).unwrap()).unwrap();
            let ix=settle([call;32]); let before=snapshot(&svm);
            if bps>0&&call==2 {
                let error=run(&mut svm,ix).unwrap_err(); assert!(error.contains("MintClaimAmountMismatchV3"),"{error}");
                assert_eq!(snapshot(&svm),before); assert!(svm.get_account(&claim(&[call;32])).is_none());
                break;
            }
            run(&mut svm,ix.clone()).unwrap();
            let l=MintTokenLedgerV3::try_deserialize(&mut svm.get_account(&ledger).unwrap().data.as_slice()).unwrap();
            let custody=svm.get_account(&router_token).unwrap();
            let amount=StateWithExtensions::<spl22::state::Account>::unpack(&custody.data).unwrap().base.amount;
            assert_eq!(l.settled,u64::from(call)); assert_eq!(l.paid.iter().sum::<u64>()+amount,l.settled);
            if call==1 {
                assert_eq!(amount,1);
                let receipt=MintClaimRecordV3::try_deserialize(&mut svm.get_account(&claim(&[call;32])).unwrap().data.as_slice()).unwrap();
                assert_eq!(receipt.total_lamports,1); assert_eq!(receipt.category_lamports,[0;7]);
                let before=snapshot(&svm); assert!(run(&mut svm,settle([99;32])).is_err());
                assert_eq!(snapshot(&svm),before); assert!(svm.get_account(&claim(&[99;32])).is_none());
            }
            if call==20 { assert_eq!(l.paid,[16,1,1,1,1,0,0,0]); assert_eq!(amount,0); }
            let after=snapshot(&svm); assert!(run(&mut svm,ix).is_err()); assert_eq!(snapshot(&svm),after);
        }
    }
}
