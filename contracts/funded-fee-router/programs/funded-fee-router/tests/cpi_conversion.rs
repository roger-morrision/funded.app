//! Real captured PumpSwap CPI with synthetic paired-fee custody in LiteSVM.
//! Opt in with a public fixture and a test-only binary containing its pool.
#![cfg(feature = "mainnet-v3-program")]
use anchor_lang::{prelude::Pubkey, AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas,
    solana_program::{instruction::{AccountMeta, Instruction}, program_option::COption, program_pack::Pack}};
use anchor_spl::{associated_token::{get_associated_token_address_with_program_id,spl_associated_token_account}, token::spl_token};
use litesvm::LiteSVM;
use serde_json::Value;
use solana_keypair_lite::Keypair;
use solana_message_lite::{v0,AddressLookupTableAccount,Message,VersionedMessage};
use solana_signer_lite::Signer;
use solana_rent::Rent;
use solana_transaction_lite::versioned::VersionedTransaction;
use std::{path::PathBuf,str::FromStr};
mod support;

fn pk(s:&str)->Pubkey{Pubkey::from_str(s).unwrap()}
fn hex(s:&str)->Vec<u8>{s.as_bytes().chunks_exact(2).map(|c|u8::from_str_radix(std::str::from_utf8(c).unwrap(),16).unwrap()).collect()}
fn store<T:AccountSerialize>(svm:&mut LiteSVM,address:Pubkey,value:&T){
    let mut data=vec![];value.try_serialize(&mut data).unwrap();
    svm.set_account(address,solana_account::Account{lamports:10_000_000,data,owner:funded_fee_router::id(),executable:false,rent_epoch:0}).unwrap();
}
fn send(svm:&mut LiteSVM,payer:&Keypair,signers:&[&Keypair],instructions:&[Instruction])->Result<u64,String>{
    let mut ixs=vec![Instruction::new_with_bytes(pk("ComputeBudget111111111111111111111111111111"),&[2,192,92,21,0],vec![])];
    ixs.extend_from_slice(instructions);
    let msg=Message::new_with_blockhash(&ixs,Some(&payer.pubkey()),&svm.latest_blockhash());
    let message=if msg.account_keys.len()>20{
        let address=Pubkey::new_unique();
        let addresses=msg.account_keys.iter().filter(|k|!signers.iter().any(|s|s.pubkey()==**k)).copied().collect::<Vec<_>>();
        let mut data=vec![0;56];data[..4].copy_from_slice(&1u32.to_le_bytes());data[4..12].copy_from_slice(&u64::MAX.to_le_bytes());
        for key in &addresses{data.extend_from_slice(key.as_ref());}
        svm.set_account(address,solana_account::Account{lamports:10_000_000,data,owner:pk("AddressLookupTab1e1111111111111111111111111"),executable:false,rent_epoch:0}).unwrap();
        VersionedMessage::V0(v0::Message::try_compile(&payer.pubkey(),&ixs,&[AddressLookupTableAccount{key:address,addresses}],svm.latest_blockhash()).unwrap())
    }else{VersionedMessage::Legacy(msg)};
    let tx=VersionedTransaction::try_new(message,signers).unwrap();
    let wire_size=1+64*tx.signatures.len()+tx.message.serialize().len();
    assert!(wire_size<=1232,"transaction exceeds network packet limit: {wire_size}");
    let result=svm.send_transaction(tx).map(|m|m.compute_units_consumed).map_err(|e|format!("{e:?}"));
    svm.expire_blockhash();result
}
fn token_amount(svm:&LiteSVM,address:Pubkey)->u64{
    u64::from_le_bytes(svm.get_account(&address).unwrap().data[64..72].try_into().unwrap())
}

#[test]
#[ignore = "requires finalized public USDC/WSOL pool snapshot and matching conversion binary"]
fn paired_token_to_sol_reconciles_dex_custody_and_rejects_replay(){
    run(false,false,false);
}
#[test]
#[ignore = "requires finalized public USDC/WSOL pool snapshot and matching conversion binary"]
fn prefunded_wsol_is_returned_without_inflating_conversion_credit(){
    run(true,false,false);
}
#[test]
#[ignore = "requires finalized public USDC/WSOL pool snapshot and matching conversion binary"]
fn conversion_credit_is_not_charged_again_by_a_later_native_settlement(){
    run(false,true,false);
}
#[test]
#[ignore = "requires finalized public USDC/WSOL pool snapshot and matching conversion binary"]
fn native_router_donation_does_not_turn_conversion_credit_into_another_allocation(){
    run(false,true,true);
}
fn run(prefund_wsol:bool,settle_native:bool,donate_native:bool){
    let directory=PathBuf::from(std::env::var("FUNDED_CPI_FIXTURE").expect("snapshot directory"));
    let fixture:Value=serde_json::from_slice(&std::fs::read(directory.join("fixture.json")).unwrap()).unwrap();
    let key=|field:&str|pk(fixture[field].as_str().unwrap());
    let program=funded_fee_router::id();
    assert_eq!(program,key("routerProgram"));
    let sell = fixture["venue"] == "sell";
    let swap = if sell { &fixture["sell"] } else { &fixture["buy"] };
    let category = fixture["category"].as_u64().unwrap() as u8;
    assert!((5..=7).contains(&category));
    let index = usize::from(category);
    let quote = if sell {
        assert_eq!(key("market"), pk("Gf7sXMoP8iRw4iiXmJ1nq4vxcRycbGXy5RL8a8LnTd3v"));
        assert_eq!(key("mint"), pk("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"));
        key("mint")
    } else {
        assert_eq!(fixture["venue"], "pool");
        assert_eq!(key("mint"), spl_token::native_mint::id());
        pk("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU")
    };
    let dex_quote = if sell { spl_token::native_mint::id() } else { quote };
    assert_eq!(pk(swap["keys"][4]["pubkey"].as_str().unwrap()),dex_quote);
    let mut svm=LiteSVM::new();
    for account in fixture["accounts"].as_array().unwrap(){
        if account["executable"].as_bool().unwrap(){continue;}
        svm.set_account(pk(account["address"].as_str().unwrap()),solana_account::Account{
            lamports:account["lamports"].as_u64().unwrap(),data:hex(account["dataHex"].as_str().unwrap()),
            owner:pk(account["owner"].as_str().unwrap()),executable:false,rent_epoch:0}).unwrap();
    }
    for dex in fixture["programs"].as_array().unwrap(){
        let bytes=std::fs::read(directory.join(dex["file"].as_str().unwrap())).unwrap();
        let hash=solana_sha256_hasher::hashv(&[&bytes]).to_bytes().iter().map(|b|format!("{b:02x}")).collect::<String>();
        assert_eq!(hash,dex["sha256"].as_str().unwrap());
        svm.add_program(pk(dex["address"].as_str().unwrap()),&bytes).unwrap();
    }
    assert!(!fixture["programs"].as_array().unwrap().is_empty());
    svm.add_program(program,&support::program_bytes()).unwrap();
    let (owner,operator,price)=(Keypair::new(),Keypair::new(),Keypair::new());
    for signer in [&owner,&operator,&price]{svm.airdrop(&signer.pubkey(),2_000_000_000).unwrap();}
    let program_data=support::set_upgrade_owner(&mut svm,program,owner.pubkey());
    let router=Pubkey::find_program_address(&[funded_fee_router::SEED],&program).0;
    let initialize=Instruction::new_with_bytes(program,&funded_fee_router::instruction::Initialize{}.data(),
        funded_fee_router::accounts::Initialize{authority:operator.pubkey(),app_owner:owner.pubkey(),router,program,program_data,
            system_program:anchor_lang::system_program::ID}.to_account_metas(None));
    send(&mut svm,&operator,&[&operator,&owner],&[initialize]).unwrap();
    let source=key("sourceMint");let vault=key("vault");let creator=Pubkey::new_unique();
    let (policy,policy_bump)=Pubkey::find_program_address(&[b"mint-agency-policy-v3",source.as_ref()],&program);
    store(&mut svm,policy,&funded_fee_router::MintAgencyPolicyV3{
        mint:source,creator,authority:operator.pubkey(),protocol_units:[500_000,250_000,250_000,250_000,250_000,250_000,250_000],
        settled_lamports:if settle_native{1}else{0},
        paid_lamports:[0;8],withdrawn_lamports:[0;8],directed_units:[8_000_000,0,0],directed_released:[0;3],
        selected_agents:0,agent_spent:[0;3],completed_agents:0,last_promotion_at:0,promotion_sequence:0,
        promotion_recipient:creator,config_revision:1,bump:policy_bump,
        remainder:if settle_native{[8_000_000,500_000,250_000,250_000,250_000,250_000,250_000,250_000]}else{[0;8]},
        credit_base:[0;8],directed_ceiling:[0;3],directed_remainder:[0;3],directed_pool_base:0,
        agent_ceiling:[0;3],agent_remainder:[0;3],agent_pool_base:0});
    let (ledger,ledger_bump)=Pubkey::find_program_address(&[funded_fee_router::MINT_TOKEN_LEDGER_V3_SEED,source.as_ref(),quote.as_ref()],&program);
    let mut paid=[0;8];paid[index]=1_000_000;
    store(&mut svm,ledger,&funded_fee_router::MintTokenLedgerV3{
        mint:source,quote_mint:quote,settled:1_000_000,paid,withdrawn:[0;8],released:[0;3],bump:ledger_bump,
        remainder:[0;8],directed_ceiling:[0;3],directed_remainder:[0;3],directed_pool_base:0});
    let quote_ata=get_associated_token_address_with_program_id(&vault,&quote,&spl_token::ID);
    let wsol_ata=get_associated_token_address_with_program_id(&vault,&spl_token::native_mint::id(),&spl_token::ID);
    let mut token_data=vec![0;spl_token::state::Account::LEN];
    spl_token::state::Account::pack(spl_token::state::Account{
        mint:quote,owner:vault,amount:1_000_000,delegate:COption::None,state:spl_token::state::AccountState::Initialized,
        is_native:COption::None,delegated_amount:0,close_authority:COption::None},&mut token_data).unwrap();
    svm.set_account(quote_ata,solana_account::Account{
        lamports:10_000_000,data:token_data,owner:spl_token::ID,executable:false,rent_epoch:0}).unwrap();
    let price_config=Pubkey::find_program_address(&[b"buyback-price-signer-v1"],&program).0;
    store(&mut svm,price_config,&funded_fee_router::instructions::buyback_price::BuybackPriceConfig{price_signer:price.pubkey()});
    let credit=Pubkey::find_program_address(&[funded_fee_router::MINT_SOL_CREDIT_V3_SEED,source.as_ref()],&program).0;
    let conversion_id=[8;32];
    let receipt=Pubkey::find_program_address(&[funded_fee_router::MINT_TOKEN_CONVERSION_V3_SEED,source.as_ref(),&conversion_id],&program).0;
    let pool=key("market");
    let mut accounts=funded_fee_router::accounts::ConvertTokenBudgetV3{
        authority:operator.pubkey(),mint:source,quote_mint:quote,legacy_router:router,policy,ledger,vault,
        vault_token:quote_ata,wsol_token:wsol_ata,credit,receipt,token_program:spl_token::ID,
        quote_token_program:spl_token::ID,associated_token_program:anchor_spl::associated_token::ID,
        pump_swap_program:pk("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"),
        system_program:anchor_lang::system_program::ID}.to_account_metas(None);
    let buy=swap["keys"].as_array().unwrap();
    for account in buy{accounts.push(AccountMeta{
        pubkey:pk(account["pubkey"].as_str().unwrap()),is_signer:false,is_writable:account["isWritable"].as_bool().unwrap()});}
    accounts.push(AccountMeta::new_readonly(price_config,false));
    accounts.push(AccountMeta::new_readonly(price.pubkey(),true));
    let min_out:u64=fixture[if sell { "minQuoteOut" } else { "minBaseAmountOut" }].as_str().unwrap().parse().unwrap();
    assert!(min_out>1);
    let ix=Instruction::new_with_bytes(program,&funded_fee_router::instruction::ConvertTokenBudgetV3{
        conversion_id,category,amount_in:1_000_000,min_sol_out:min_out}.data(),accounts);
    // The public pool's fee recipients need their quote-token ATAs, not synthetic DEX state.
    let mut setup=vec![];
    for (owner_index,ata_index) in [(9,10),(18,17),(buy.len()-2,buy.len()-1)]{
        let fee_owner=pk(buy[owner_index]["pubkey"].as_str().unwrap());
        let fee_ata=pk(buy[ata_index]["pubkey"].as_str().unwrap());
        assert_eq!(fee_ata,get_associated_token_address_with_program_id(&fee_owner,&dex_quote,&spl_token::ID));
        setup.push(spl_associated_token_account::instruction::create_associated_token_account_idempotent(
            &operator.pubkey(),&fee_owner,&dex_quote,&spl_token::ID));
    }
    send(&mut svm,&operator,&[&operator],&setup).unwrap();
    let market_base=pk(buy[7]["pubkey"].as_str().unwrap());
    let market_quote=pk(buy[8]["pubkey"].as_str().unwrap());
    let before_market_base=token_amount(&svm,market_base);
    let before_market_quote=token_amount(&svm,market_quote);
    let donated_wsol=if prefund_wsol{700_000}else{0};
    if donated_wsol>0{
        let donor=Keypair::new();svm.airdrop(&donor.pubkey(),100_000_000).unwrap();
        let donation=anchor_lang::solana_program::system_instruction::transfer(&donor.pubkey(),&wsol_ata,donated_wsol);
        send(&mut svm,&donor,&[&donor],&[donation]).unwrap();
    }
    let before_pool=svm.get_account(&pool).unwrap();
    let before_policy=svm.get_account(&policy).unwrap();
    let before_ledger=svm.get_account(&ledger).unwrap();
    let before_vault=svm.get_account(&vault).map_or(0,|a|a.lamports);
    let mut wrong_price=ix.clone();let impostor=Keypair::new();svm.airdrop(&impostor.pubkey(),100_000_000).unwrap();
    *wrong_price.accounts.last_mut().unwrap()=AccountMeta::new_readonly(impostor.pubkey(),true);
    assert!(send(&mut svm,&operator,&[&operator,&impostor],&[wrong_price]).is_err());
    if sell {
        for (position, substitute) in [(16, source), (19, spl_token::native_mint::id()), (2, source),
            (23, market_quote)] {
            let mut invalid = ix.clone();
            invalid.accounts[position].pubkey = substitute;
            assert!(send(&mut svm,&operator,&[&operator,&price],&[invalid]).is_err());
        }
        let mut wrong_operator = ix.clone();
        wrong_operator.accounts[0].pubkey = impostor.pubkey();
        assert!(send(&mut svm,&impostor,&[&impostor,&price],&[wrong_operator]).is_err());
    }
    let mut impossible=ix.clone();
    impossible.data[49..57].copy_from_slice(&u64::MAX.to_le_bytes());
    assert!(send(&mut svm,&operator,&[&operator,&price],&[impossible]).is_err());
    assert_eq!(svm.get_account(&pool).unwrap(),before_pool);
    assert_eq!(svm.get_account(&policy).unwrap(),before_policy);
    assert_eq!(svm.get_account(&ledger).unwrap(),before_ledger);
    assert_eq!(token_amount(&svm,quote_ata),1_000_000);
    assert_eq!(svm.get_account(&vault).map_or(0,|a|a.lamports),before_vault);
    assert_eq!(svm.get_account(&wsol_ata).map_or(0,|a|a.lamports),donated_wsol);
    assert!(svm.get_account(&receipt).is_none());
    assert_eq!(token_amount(&svm,market_base),before_market_base);
    assert_eq!(token_amount(&svm,market_quote),before_market_quote);
    assert!(svm.get_account(&credit).is_none());
    let compute=send(&mut svm,&operator,&[&operator,&price],&[ix.clone()]).unwrap();
    let converted=funded_fee_router::MintTokenConversionV3::try_deserialize(&mut &svm.get_account(&receipt).unwrap().data[..]).unwrap();
    let credits=funded_fee_router::MintSolCreditV3::try_deserialize(&mut &svm.get_account(&credit).unwrap().data[..]).unwrap();
    let ledger_after=funded_fee_router::MintTokenLedgerV3::try_deserialize(&mut &svm.get_account(&ledger).unwrap().data[..]).unwrap();
    let policy_after=funded_fee_router::MintAgencyPolicyV3::try_deserialize(&mut &svm.get_account(&policy).unwrap().data[..]).unwrap();
    assert_eq!(converted.spent_quote,1_000_000-token_amount(&svm,quote_ata));
    assert!(converted.spent_quote>0&&converted.received_lamports>=min_out);
    if sell {
        assert_eq!(converted.spent_quote, 1_000_000);
        assert_eq!(token_amount(&svm,market_base)-before_market_base, converted.spent_quote);
        assert!(before_market_quote-token_amount(&svm,market_quote)>=converted.received_lamports);
    } else {
        assert!(token_amount(&svm,market_base)<before_market_base);
        assert!(token_amount(&svm,market_quote)>before_market_quote);
    }
    assert_eq!(converted.pool,pool);
    assert_eq!(converted.conversion_id,conversion_id);
    assert_eq!(converted.category,category);
    assert_eq!(credits.credited[index],converted.received_lamports);
    assert_eq!(policy_after.credit_base,credits.credited);
    assert_eq!(ledger_after.withdrawn[index],converted.spent_quote);
    assert_eq!(policy_after.paid_lamports[index],converted.received_lamports);
    let reserve=svm.get_sysvar::<Rent>().minimum_balance(0);
    assert_eq!(svm.get_account(&vault).unwrap().lamports-before_vault,converted.received_lamports+reserve+donated_wsol);
    assert!(svm.get_account(&wsol_ata).is_none_or(|a|a.lamports==0));
    let tracked = [vault, quote_ata, wsol_ata, market_base, market_quote, pool, ledger, policy, credit, receipt];
    let final_accounts = tracked.map(|key| svm.get_account(&key));
    assert!(send(&mut svm,&operator,&[&operator,&price],&[ix]).is_err());
    assert_eq!(tracked.map(|key| svm.get_account(&key)),final_accounts);
    if settle_native {
        native_settlement_control(&mut svm,&operator,program,source,creator,router,policy,credit,receipt,ledger,
            converted.received_lamports,donate_native);
    }
    println!("CONVERSION_CPI_EVIDENCE slot={} compute={} spent_quote={} received_lamports={} donated_wsol={} receipt={}",
        fixture["slot"],compute,converted.spent_quote,converted.received_lamports,donated_wsol,receipt);
}

#[allow(clippy::too_many_arguments)]
fn native_settlement_control(svm:&mut LiteSVM,operator:&Keypair,program:Pubkey,mint:Pubkey,creator:Pubkey,
    legacy_router:Pubkey,policy:Pubkey,credit:Pubkey,conversion_receipt:Pubkey,ledger:Pubkey,
    received:u64,donation:bool){
    let (router,bump)=Pubkey::find_program_address(&[funded_fee_router::MINT_ROUTER_V3_SEED,mint.as_ref()],&program);
    let mut data=vec![0;funded_fee_router::MINT_ROUTER_V3_DATA_LEN];
    data[..8].copy_from_slice(funded_fee_router::MINT_ROUTER_V3_MAGIC);data[8]=funded_fee_router::MINT_ROUTER_V3_VERSION;
    data[9..41].copy_from_slice(&funded_fee_router::POLICY_HASH);data[41..73].copy_from_slice(operator.pubkey().as_ref());
    data[73..105].copy_from_slice(mint.as_ref());data[105]=bump;
    let router_reserve=svm.get_sysvar::<Rent>().minimum_balance(data.len());
    // A prior one-lamport native collection is still entirely carried as dust.
    svm.set_account(router,solana_account::Account{lamports:router_reserve+1,data,owner:program,executable:false,rent_epoch:0}).unwrap();
    let vaults:[Pubkey;8]=std::array::from_fn(|i|Pubkey::find_program_address(
        &[funded_fee_router::MINT_VAULT_V3_SEED,mint.as_ref(),&[i as u8]],&program).0);
    let claim_address=|id:&[u8;32]|Pubkey::find_program_address(
        &[funded_fee_router::MINT_CLAIM_V3_SEED,mint.as_ref(),id],&program).0;
    let settle=|id:[u8;32],amount:u64|{
        let mut metas=funded_fee_router::accounts::SettleAgencyMintV3Auto{authority:operator.pubkey(),creator,mint,legacy_router,
            router,policy,claim:claim_address(&id),system_program:anchor_lang::system_program::ID}.to_account_metas(None);
        metas.extend(vaults.map(|key|AccountMeta::new(key,false)));metas.push(AccountMeta::new_readonly(credit,false));
        Instruction::new_with_bytes(program,&funded_fee_router::instruction::SettleAgencyMintV3Auto{
            claim_id:id,expected_lamports:amount}.data(),metas)
    };
    let tracked:Vec<_>=[router,policy,credit,conversion_receipt,ledger].into_iter().chain(vaults).collect();
    let snapshot=|svm:&LiteSVM|tracked.iter().map(|key|svm.get_account(key)).collect::<Vec<_>>();
    // Already-counted dust cannot back another unique native claim. Each real
    // one-lamport top-up then permits exactly that new collection.
    for byte in [71,72] {
        let id=[byte;32];let ix=settle(id,1);let before=snapshot(svm);
        assert!(send(svm,operator,&[operator],&[ix.clone()]).is_err());
        assert_eq!(snapshot(svm),before);assert!(svm.get_account(&claim_address(&id)).is_none());
        send(svm,operator,&[operator],&[anchor_lang::solana_program::system_instruction::transfer(
            &operator.pubkey(),&router,1),ix.clone()]).unwrap();
        let receipt=funded_fee_router::MintAgencyClaimV3::try_deserialize(
            &mut svm.get_account(&claim_address(&id)).unwrap().data.as_slice()).unwrap();
        assert_eq!(receipt.total_lamports,1);
        let after=snapshot(svm);assert!(send(svm,operator,&[operator],&[ix]).is_err());assert_eq!(snapshot(svm),after);
    }
    let amount=4_000;
    let donated=if donation{received}else{0};
    send(svm,operator,&[operator],&[anchor_lang::solana_program::system_instruction::transfer(
        &operator.pubkey(),&router,amount+donated)]).unwrap();
    let claim_id=[74;32];let claim=claim_address(&claim_id);let ix=settle(claim_id,amount);
    let original_policy=svm.get_account(&policy).unwrap();
    let before_policy=funded_fee_router::MintAgencyPolicyV3::try_deserialize(&mut original_policy.data.as_slice()).unwrap();
    let index=before_policy.credit_base.iter().position(|value|*value==received).unwrap();
    // A partial historical credit-base restore is refused without consuming
    // either the exact collection or the unrelated native donation.
    let mut inconsistent=funded_fee_router::MintAgencyPolicyV3::try_deserialize(&mut original_policy.data.as_slice()).unwrap();
    inconsistent.credit_base[index]=0;
    let mut bad=original_policy.clone();bad.data.clear();inconsistent.try_serialize(&mut bad.data).unwrap();
    svm.set_account(policy,bad).unwrap();let before_bad=snapshot(svm);
    let error=send(svm,operator,&[operator],&[ix.clone()]).unwrap_err();
    assert!(error.contains("InvalidAgencyPolicyV3"),"{error}");
    assert_eq!(snapshot(svm),before_bad);assert!(svm.get_account(&claim).is_none());
    // Restore only this VM fixture's original coherent state, never repair it
    // in the production instruction, and exercise the valid native collection.
    svm.set_account(policy,original_policy).unwrap();
    let before_vaults=vaults.map(|key|svm.get_account(&key).map_or(0,|a|a.lamports));
    let before_router=svm.get_account(&router).unwrap().lamports;
    let before_credit=svm.get_account(&credit).unwrap();
    let before_conversion=svm.get_account(&conversion_receipt).unwrap();
    let before_ledger=svm.get_account(&ledger).unwrap();
    send(svm,operator,&[operator],&[ix.clone()]).unwrap();
    let saved=funded_fee_router::MintAgencyClaimV3::try_deserialize(&mut svm.get_account(&claim).unwrap().data.as_slice()).unwrap();
    let after=funded_fee_router::MintAgencyPolicyV3::try_deserialize(&mut svm.get_account(&policy).unwrap().data.as_slice()).unwrap();
    assert_eq!(saved.total_lamports,amount);assert_eq!(saved.category_lamports.iter().sum::<u64>(),amount);
    assert_eq!(before_router-svm.get_account(&router).unwrap().lamports,amount);
    assert_eq!(svm.get_account(&router).unwrap().lamports,router_reserve+1+donated);
    assert_eq!(after.credit_base,before_policy.credit_base);
    assert_eq!(after.settled_lamports,before_policy.settled_lamports+amount);
    let reserve=svm.get_sysvar::<Rent>().minimum_balance(0);
    let units=[8_000_000u64,500_000,250_000,250_000,250_000,250_000,250_000,250_000];
    for i in 0..8 {
        assert_eq!(after.paid_lamports[i]-before_policy.paid_lamports[i],saved.category_lamports[i]);
        assert_eq!(svm.get_account(&vaults[i]).unwrap().lamports-before_vaults[i],
            saved.category_lamports[i]+reserve.saturating_sub(before_vaults[i]));
        assert_eq!(u128::from(after.paid_lamports[i]-after.credit_base[i])*10_000_000+u128::from(after.remainder[i]),
            u128::from(after.settled_lamports)*u128::from(units[i]));
    }
    assert_eq!(svm.get_account(&credit).unwrap(),before_credit);
    assert_eq!(svm.get_account(&conversion_receipt).unwrap(),before_conversion);
    assert_eq!(svm.get_account(&ledger).unwrap(),before_ledger);
    let final_accounts=snapshot(svm);assert!(send(svm,operator,&[operator],&[ix]).is_err());
    assert_eq!(snapshot(svm),final_accounts);
    println!("CONVERSION_NATIVE_SETTLEMENT_EVIDENCE received={} native_claim={} unrelated_donation={} retained_credit={} router_debit={}",
        received,amount,donated,after.credit_base[index],amount);
}
