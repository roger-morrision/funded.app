//! Synthetic custody against the approved Devnet ELF or an explicitly fingerprinted
//! local QA candidate. These are VM outcomes, not live receipts or release approval.
use super::{fixture, store, support};
use anchor_lang::{prelude::Pubkey, AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas,
    solana_program::{instruction::{Instruction, AccountMeta}, system_program}};
use anchor_spl::{associated_token::{get_associated_token_address_with_program_id as ata, spl_associated_token_account},
    token::spl_token, token_2022::spl_token_2022 as spl22};
use spl22::extension::{BaseStateWithExtensions, StateWithExtensions, ExtensionType};
use funded_fee_router::{accounts, instruction, MintAgencyPolicyV3, MintTokenLedgerV3, MintWithdrawalV3, MintWithdrawalApprovalV3};
use litesvm::LiteSVM;
use solana_keypair_lite::Keypair;
use solana_signer_lite::Signer;
use solana_message_lite::{Message, VersionedMessage};
use solana_transaction_lite::versioned::VersionedTransaction;

const AMOUNT: u64 = 1_000;
fn send_many(svm: &mut LiteSVM, payer: &Keypair, signers: &[&Keypair], instructions: &[Instruction]) -> Result<u64,String> {
    let message=Message::new_with_blockhash(instructions,Some(&payer.pubkey()),&svm.latest_blockhash());
    let tx=VersionedTransaction::try_new(VersionedMessage::Legacy(message),signers).unwrap();
    let result=svm.send_transaction(tx).map(|meta|meta.fee).map_err(|error|format!("{error:?}"));
    svm.expire_blockhash();result
}
fn units(svm: &LiteSVM, address: Pubkey) -> u64 {
    svm.get_account(&address).map(|account|StateWithExtensions::<spl22::state::Account>::unpack(&account.data).unwrap().base.amount).unwrap_or(0)
}
fn balance(svm: &LiteSVM, address: Pubkey) -> u64 { svm.get_account(&address).map(|a|a.lamports).unwrap_or(0) }
fn read<T: AccountDeserialize>(svm: &LiteSVM, address: Pubkey) -> T {
    T::try_deserialize(&mut svm.get_account(&address).unwrap().data.as_slice()).unwrap()
}
struct Case { svm:LiteSVM, authority:Keypair, creator:Keypair, referral:Keypair, x_wallet:Keypair,
    coin:Pubkey, quote:Pubkey, token:Pubkey, header:Pubkey, policy:Pubkey, ledger:Pubkey,
    vaults:Vec<Pubkey>, automation:Pubkey, reward_vault:Pubkey }

fn setup(token:Pubkey, transfer_fee:bool) -> Case {
    let bytes=support::program_bytes();
    let hash=solana_sha256_hasher::hash(&bytes).to_bytes().iter().map(|v|format!("{v:02x}")).collect::<String>();
    if let Some(path)=std::env::var_os("FUNDED_PAIRED_CANDIDATE_MANIFEST") {
        let path=std::path::PathBuf::from(path);
        let candidate:serde_json::Value=serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(candidate["kind"],"unreviewed-v3-qa-candidate");
        assert_eq!(candidate["profile"],"devnet-configurable");
        assert_eq!(candidate["programId"],funded_fee_router::id().to_string());
        assert_eq!(candidate["bytecodeBytes"].as_u64(),Some(bytes.len() as u64));
        assert_eq!(candidate["bytecodeSha256"].as_str(),Some(hash.as_str()));
        let archive=path.parent().unwrap().join(candidate["sourceArchive"].as_str().expect("frozen source archive"));
        let archive_hash=solana_sha256_hasher::hash(&std::fs::read(archive).unwrap()).to_bytes()
            .iter().map(|v|format!("{v:02x}")).collect::<String>();
        assert_eq!(candidate["sourceArchiveSha256"].as_str(),Some(archive_hash.as_str()));
    } else {
        assert_eq!(bytes.len(),1_265_936,"This suite requires the captured approved executable or an explicit local QA candidate manifest.");
        assert_eq!(hash,"bf86cb2ba9e3a8c6f67c40f2446d50dec47b112114990e326754d984de5a14bc");
    }
    assert_eq!(funded_fee_router::id(),anchor_lang::prelude::pubkey!("9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf"));
    let (mut svm,authority,program_data)=fixture();
    let creator=Keypair::new();let referral=Keypair::new();let x_wallet=Keypair::new();
    for wallet in [&authority,&creator,&referral,&x_wallet] { svm.airdrop(&wallet.pubkey(),10_000_000_000).unwrap(); }
    let program=funded_fee_router::id();let op=authority.pubkey();let coin=Pubkey::new_unique();let quote=Pubkey::new_unique();
    let pda=|seeds:&[&[u8]]|Pubkey::find_program_address(seeds,&program);
    let header=pda(&[funded_fee_router::SEED]).0;
    send_many(&mut svm,&authority,&[&authority],&[Instruction::new_with_bytes(program,&instruction::Initialize{}.data(),
        accounts::Initialize{authority:op,app_owner:op,router:header,program,program_data,system_program:system_program::ID}.to_account_metas(None))]).unwrap();
    let extension=if transfer_fee {vec![ExtensionType::TransferFeeConfig]} else {vec![]};
    let size=ExtensionType::try_calculate_account_len::<spl22::state::Mint>(&extension).unwrap();
    store(&mut svm,quote,token,vec![0;size]);
    if transfer_fee {send_many(&mut svm,&authority,&[&authority],&[spl22::extension::transfer_fee::instruction::initialize_transfer_fee_config(&token,&quote,None,None,100,5_000).unwrap()]).unwrap();}
    send_many(&mut svm,&authority,&[&authority],&[spl22::instruction::initialize_mint2(&token,&quote,&op,None,6).unwrap()]).unwrap();
    let (policy,bump)=pda(&[b"mint-agency-policy-v3",coin.as_ref()]);
    let mut data=vec![];
    MintAgencyPolicyV3{mint:coin,creator:creator.pubkey(),authority:op,protocol_units:[0,2_000_000,0,0,0,0,0],settled_lamports:0,
        paid_lamports:[0;8],withdrawn_lamports:[0;8],directed_units:[4_000_000,0,4_000_000],directed_released:[0;3],
        selected_agents:0,agent_spent:[0;3],completed_agents:0,last_promotion_at:0,promotion_sequence:0,
        promotion_recipient:Pubkey::default(),config_revision:1,bump,remainder:[0;8],credit_base:[0;8],
        directed_ceiling:[0;3],directed_remainder:[0;3],directed_pool_base:0,
        agent_ceiling:[0;3],agent_remainder:[0;3],agent_pool_base:0}.try_serialize(&mut data).unwrap();
    store(&mut svm,policy,program,data);
    let (ledger,ledger_bump)=pda(&[funded_fee_router::MINT_TOKEN_LEDGER_V3_SEED,coin.as_ref(),quote.as_ref()]);
    let mut paid=[0;8];paid[0]=8_000;paid[2]=2_000;let mut data=vec![];
    MintTokenLedgerV3{mint:coin,quote_mint:quote,settled:10_000,paid,withdrawn:[0;8],released:[0;3],bump:ledger_bump,
        remainder:[0;8],directed_ceiling:[0;3],directed_remainder:[0;3],directed_pool_base:0}.try_serialize(&mut data).unwrap();
    store(&mut svm,ledger,program,data);
    let vaults:Vec<_>=(0..8u8).map(|i|pda(&[funded_fee_router::MINT_VAULT_V3_SEED,coin.as_ref(),&[i]]).0).collect();
    for (category,amount) in [(0,8_000),(2,2_000)] {
        let owner=vaults[category];let destination=ata(&owner,&quote,&token);
        send_many(&mut svm,&authority,&[&authority],&[spl_associated_token_account::instruction::create_associated_token_account_idempotent(&op,&owner,&quote,&token),
            spl22::instruction::mint_to(&token,&quote,&destination,&op,&[],amount).unwrap()]).unwrap();
    }
    let automation=pda(&[b"mint-automation-v3",coin.as_ref()]).0;
    let before=balance(&svm,op);
    let setup_fee=send_many(&mut svm,&authority,&[&authority],&[Instruction::new_with_bytes(program,&instruction::InitializeMintAutomationV3{
        recipients:[op,referral.pubkey(),Pubkey::default(),Pubkey::default()]}.data(),accounts::InitializeMintAutomationV3{
            authority:op,creator:creator.pubkey(),mint:coin,legacy_router:header,policy,automation,system_program:system_program::ID}.to_account_metas(None))]).unwrap();
    let account=svm.get_account(&automation).unwrap();assert_eq!(account.data.len(),233);assert_eq!(account.owner,program);
    assert_eq!(account.lamports,svm.minimum_balance_for_rent_exemption(233));assert_eq!(balance(&svm,op),before-setup_fee-account.lamports);
    let reward_vault=pda(&[b"reward-vault-v1",op.as_ref(),coin.as_ref()]).0;
    let before=balance(&svm,op);
    let setup_fee=send_many(&mut svm,&authority,&[&authority],&[Instruction::new_with_bytes(program,&instruction::InitializeRewardVault{}.data(),
        accounts::InitializeRewardVault{authority:op,mint:coin,vault:reward_vault,legacy_router:header,system_program:system_program::ID}.to_account_metas(None))]).unwrap();
    let account=svm.get_account(&reward_vault).unwrap();assert_eq!(account.data.len(),73);
    assert_eq!(account.lamports,svm.minimum_balance_for_rent_exemption(73));assert_eq!(balance(&svm,op),before-setup_fee-account.lamports);
    Case{svm,authority,creator,referral,x_wallet,coin,quote,token,header,policy,ledger,vaults,automation,reward_vault}
}

fn withdrawal(f:&Case,kind:u8,recipient:Pubkey,id:[u8;32]) -> (Vec<Instruction>,Pubkey,Pubkey,Pubkey) {
    let program=funded_fee_router::id();let category=if kind==1 {2} else {0};let beneficiary=if kind==1 {4} else if kind==2 {1} else {0};
    let pda=|label:&[u8]|Pubkey::find_program_address(&[label,f.coin.as_ref(),f.quote.as_ref(),&id],&program).0;
    let approval=pda(funded_fee_router::MINT_TOKEN_APPROVAL_V3_SEED);let receipt=pda(funded_fee_router::MINT_TOKEN_WITHDRAWAL_V3_SEED);
    let destination=ata(&recipient,&f.quote,&f.token);let payer=if kind==2 {f.authority.pubkey()} else {recipient};
    let mut instructions=vec![spl_associated_token_account::instruction::create_associated_token_account_idempotent(&payer,&recipient,&f.quote,&f.token)];
    if kind==1 {
        let mut metas=accounts::ApproveProtectedTokenWithdrawalV3{authority:f.authority.pubkey(),creator:f.creator.pubkey(),mint:f.coin,
            quote_mint:f.quote,legacy_router:f.header,policy:f.policy,recipient,approval,system_program:system_program::ID}.to_account_metas(None);
        metas.push(AccountMeta::new_readonly(f.automation,false));
        instructions.push(Instruction::new_with_bytes(program,&instruction::ApproveProtectedTokenWithdrawalV3{withdrawal_id:id,category,beneficiary,amount:AMOUNT}.data(),metas));
    }
    let mut metas=accounts::DisburseProtectedMintTokenV3{authority:f.authority.pubkey(),creator:f.creator.pubkey(),mint:f.coin,quote_mint:f.quote,
        legacy_router:f.header,policy:f.policy,ledger:f.ledger,vault:f.vaults[category as usize],vault_token:ata(&f.vaults[category as usize],&f.quote,&f.token),
        recipient_owner:recipient,recipient_token:destination,approval,withdrawal:receipt,token_program:f.token,system_program:system_program::ID}.to_account_metas(None);
    metas.push(AccountMeta::new_readonly(f.automation,false));
    instructions.push(Instruction::new_with_bytes(program,&instruction::DisburseProtectedMintTokenV3{withdrawal_id:id,category,beneficiary,amount:AMOUNT,holder_amount:0}.data(),metas));
    (instructions,destination,receipt,approval)
}

#[test]
fn creator_referral_and_x_funding_preserve_exact_tokens_receipts_and_payer_rent() {
    for token in [spl_token::ID,spl22::ID] {
        let mut f=setup(token,false);
        for kind in 0..3u8 {
            let recipient=if kind==0 {f.creator.pubkey()} else if kind==1 {f.referral.pubkey()} else {f.reward_vault};
            let id=[20+kind;32];let (instructions,destination,receipt,approval)=withdrawal(&f,kind,recipient,id);
            let wallet=if kind==0 {&f.creator} else if kind==1 {&f.referral} else {&f.x_wallet};
            let category=if kind==1 {2} else {0};let source=ata(&f.vaults[category],&f.quote,&f.token);
            let source_before=units(&f.svm,source);let wallet_before=balance(&f.svm,wallet.pubkey());let authority_before=balance(&f.svm,f.authority.pubkey());
            assert!(f.svm.get_account(&destination).is_none());
            let fee=send_many(&mut f.svm,wallet,&[wallet,&f.authority],&instructions).unwrap();
            assert_eq!(units(&f.svm,source),source_before-AMOUNT);assert_eq!(units(&f.svm,destination),AMOUNT);
            let record:MintWithdrawalV3=read(&f.svm,receipt);let receipt_account=f.svm.get_account(&receipt).unwrap();
            assert_eq!(receipt_account.owner,funded_fee_router::id());assert_eq!(receipt_account.data.len(),121);
            assert_eq!((record.withdrawal_id,record.mint,record.category,record.recipient,record.amount),(id,f.coin,category as u8,recipient,AMOUNT));
            assert_eq!(receipt_account.lamports,f.svm.minimum_balance_for_rent_exemption(121));
            let destination_account=f.svm.get_account(&destination).unwrap();assert_eq!(destination_account.owner,token);
            assert_eq!(destination_account.lamports,f.svm.minimum_balance_for_rent_exemption(destination_account.data.len()));
            let token_state=StateWithExtensions::<spl22::state::Account>::unpack(&destination_account.data).unwrap();
            assert_eq!(token_state.base.owner,recipient);assert_eq!(token_state.base.mint,f.quote);
            if token==spl22::ID {assert!(token_state.get_extension_types().unwrap().contains(&ExtensionType::ImmutableOwner));}
            let approval_rent=if kind==1 {
                let approval_account=f.svm.get_account(&approval).unwrap();let a:MintWithdrawalApprovalV3=read(&f.svm,approval);
                assert_eq!(approval_account.data.len(),124);assert_eq!(approval_account.owner,funded_fee_router::id());assert!(a.consumed);
                assert_eq!((a.withdrawal_id,a.mint,a.category,a.beneficiary,a.recipient,a.amount),(id,f.coin,2,4,recipient,AMOUNT));
                assert_eq!(approval_account.lamports,f.svm.minimum_balance_for_rent_exemption(124));approval_account.lamports
            } else {assert!(f.svm.get_account(&approval).is_none());0};
            let own_ata_rent=if kind==2 {0} else {destination_account.lamports};let x_ata_rent=if kind==2 {destination_account.lamports} else {0};
            assert_eq!(balance(&f.svm,wallet.pubkey()),wallet_before-fee-own_ata_rent);
            assert_eq!(balance(&f.svm,f.authority.pubkey()),authority_before-receipt_account.lamports-approval_rent-x_ata_rent);
            let before=(f.svm.get_account(&f.ledger),f.svm.get_account(&receipt),units(&f.svm,source),units(&f.svm,destination));
            assert!(send_many(&mut f.svm,wallet,&[wallet,&f.authority],&instructions).is_err());
            assert_eq!((f.svm.get_account(&f.ledger),f.svm.get_account(&receipt),units(&f.svm,source),units(&f.svm,destination)),before);
            println!("DEVNET_PAIRED token={token} kind={kind} units={AMOUNT} fee={fee} receipt_rent={} approval_rent={approval_rent} user_ata={own_ata_rent} authority_ata={x_ata_rent}",receipt_account.lamports);
        }
        let ledger:MintTokenLedgerV3=read(&f.svm,f.ledger);
        assert_eq!((ledger.withdrawn[0],ledger.withdrawn[2],ledger.released),(2_000,1_000,[1_000,0,1_000]));
    }
}

#[test]
fn wrong_referral_wallet_or_missing_authority_signature_cannot_create_payout_outcomes() {
    let mut f=setup(spl_token::ID,false);
    for missing_signer in [false,true] {
        let recipient=if missing_signer {f.referral.pubkey()} else {f.x_wallet.pubkey()};
        let (mut instructions,destination,receipt,approval)=withdrawal(&f,1,recipient,[40+u8::from(missing_signer);32]);
        if missing_signer {for ix in &mut instructions {for account in &mut ix.accounts {if account.pubkey==f.authority.pubkey(){account.is_signer=false;}}}}
        let before=(f.svm.get_account(&f.ledger),units(&f.svm,ata(&f.vaults[2],&f.quote,&f.token)),balance(&f.svm,f.authority.pubkey()));
        let payer=if missing_signer {&f.referral} else {&f.x_wallet};
        let signers=if missing_signer {vec![payer]} else {vec![payer,&f.authority]};
        assert!(send_many(&mut f.svm,payer,&signers,&instructions).is_err());
        assert_eq!((f.svm.get_account(&f.ledger),units(&f.svm,ata(&f.vaults[2],&f.quote,&f.token)),balance(&f.svm,f.authority.pubkey())),before);
        for account in [destination,receipt,approval] {assert!(f.svm.get_account(&account).is_none());}
    }
}

#[test]
fn transfer_fee_loss_refuses_creator_referral_and_x_funding_atomically() {
    let mut f=setup(spl22::ID,true);
    for kind in 0..3u8 {
        let recipient=if kind==0 {f.creator.pubkey()} else if kind==1 {f.referral.pubkey()} else {f.reward_vault};
        let (instructions,destination,receipt,approval)=withdrawal(&f,kind,recipient,[60+kind;32]);
        let source=ata(&f.vaults[if kind==1 {2} else {0}],&f.quote,&f.token);
        let before=(f.svm.get_account(&f.ledger),f.svm.get_account(&source),balance(&f.svm,f.authority.pubkey()));
        let wallet=if kind==0 {&f.creator} else if kind==1 {&f.referral} else {&f.x_wallet};
        let error=send_many(&mut f.svm,wallet,&[wallet,&f.authority],&instructions).unwrap_err();
        assert!(error.contains("MintClaimAmountMismatchV3"),"{error}");
        assert_eq!((f.svm.get_account(&f.ledger),f.svm.get_account(&source),balance(&f.svm,f.authority.pubkey())),before);
        for account in [destination,receipt,approval] {assert!(f.svm.get_account(&account).is_none());}
    }
}
