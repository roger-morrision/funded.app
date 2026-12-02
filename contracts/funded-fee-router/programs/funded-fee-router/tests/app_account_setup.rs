use {
    anchor_lang::{prelude::{Clock, Pubkey}, solana_program::{instruction::Instruction, program_pack::Pack, system_instruction}, InstructionData, ToAccountMetas},
    anchor_spl::{associated_token::{get_associated_token_address, spl_associated_token_account}, token::spl_token},
    litesvm::LiteSVM,
    solana_keypair_lite::Keypair,
    solana_message_lite::{Message, VersionedMessage},
    solana_sha256_hasher::hashv,
    solana_signer_lite::Signer,
    solana_transaction_lite::versioned::VersionedTransaction,
};
mod support;

fn send(svm: &mut LiteSVM, payer: &Keypair, signers: &[&Keypair], instructions: &[Instruction]) -> bool {
    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    let instructions = {
        use anchor_lang::Discriminator;
        let mut rows = instructions.to_vec();
        for ix in &mut rows {
            let mint_index = if ix.data.starts_with(funded_fee_router::instruction::ApproveCommunitySnapshot::DISCRIMINATOR) { Some(3) }
                else if ix.data.starts_with(funded_fee_router::instruction::InitializeCommunityDrop::DISCRIMINATOR) { Some(4) }
                else if ix.data.starts_with(funded_fee_router::instruction::InitializeCommunityDropFromRewardVault::DISCRIMINATOR) { Some(3) } else { None };
            if let Some(index) = mint_index {
                let policy=Pubkey::find_program_address(&[b"mint-agency-policy-v3",ix.accounts[index].pubkey.as_ref()], &ix.program_id).0;
                ix.accounts.push(anchor_lang::solana_program::instruction::AccountMeta::new_readonly(policy,false));
            }
        }
        rows
    };
    let message = Message::new_with_blockhash(&instructions, Some(&payer.pubkey()), &svm.latest_blockhash());
    let transaction = VersionedTransaction::try_new(VersionedMessage::Legacy(message), signers).unwrap();
    match svm.send_transaction(transaction) {
        Ok(_) => true,
        Err(error) => { eprintln!("transaction failed: {error:?}"); false }
    }
}

fn token_amount(svm: &LiteSVM, account: Pubkey) -> u64 {
    let data = svm.get_account(&account).unwrap().data;
    u64::from_le_bytes(data[64..72].try_into().unwrap())
}

fn leaf(drop: Pubkey, recipient: Pubkey, amount: u64, index: u32) -> [u8; 32] {
    hashv(&[b"funded-community-leaf-v1", drop.as_ref(), recipient.as_ref(), &amount.to_le_bytes(), &index.to_le_bytes()]).to_bytes()
}

#[test]
fn community_claim_duplicate_ineligible_expiry_and_owner_closeout() { community_flow(30*86400, false, false, false); }

#[test]
fn reward_vault_opening_preserves_reserve_and_claim_guards() { community_flow(30*86400, true, false, false); }

#[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
#[test]
fn configured_five_minute_claim_window_is_enforced_by_program() { community_flow(300, true, false, false); }

#[cfg(feature = "devnet-v3-program")]
#[test]
fn configured_devnet_pays_all_28_sponsored_leaves_before_expiry() { community_flow(300, true, false, true); }

#[test]
fn community_drop_preserves_unrelated_token_donation() { community_flow(30*86400, false, true, false); }

fn community_flow(window: i64, from_reward: bool, donation: bool, full_delivery: bool) {
    let program_id = funded_fee_router::id();
    let mut svm = LiteSVM::new();
    svm.add_program(program_id, &support::program_bytes()).unwrap();
    let mut initial_clock = svm.get_sysvar::<Clock>();
    initial_clock.unix_timestamp = 1_800_000_000;
    svm.set_sysvar(&initial_clock);
    let creator = Keypair::new();
    let protocol = Keypair::new();
    // The upgrade owner (app treasury) is a different key from the hot reward authority.
    let owner = Keypair::new();
    let program_data = support::set_upgrade_owner(&mut svm, program_id, owner.pubkey());
    let mint = Keypair::new();
    let eligibility = Keypair::new();
    let eligible_a = Keypair::new();
    let eligible_b = Keypair::new();
    let ineligible = Keypair::new();
    svm.airdrop(&creator.pubkey(), 1_000_000_000).unwrap();
    svm.airdrop(&owner.pubkey(), 100_000_000).unwrap();
    svm.airdrop(&protocol.pubkey(), if full_delivery { 3_200_000_000 } else { 100_000_000 }).unwrap();
    let (legacy_router, _) = Pubkey::find_program_address(&[b"funded-fee-router-v1"], &program_id);
    let initialize_router = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::Initialize {}.data(),
        funded_fee_router::accounts::Initialize { authority:protocol.pubkey(), app_owner:owner.pubkey(), router:legacy_router,
            program:program_id, program_data, system_program:anchor_lang::system_program::ID }.to_account_metas(None));
    assert!(send(&mut svm, &protocol, &[&protocol, &owner], &[initialize_router]));
    let token_program = spl_token::ID;
    for token_mint in [&mint, &eligibility] {
        let instructions = [
            system_instruction::create_account(&creator.pubkey(), &token_mint.pubkey(), 2_000_000, spl_token::state::Mint::LEN as u64, &token_program),
            spl_token::instruction::initialize_mint2(&token_program, &token_mint.pubkey(), &creator.pubkey(),
                None, if full_delivery { 6 } else { 0 }).unwrap(),
        ];
        assert!(send(&mut svm, &creator, &[&creator, token_mint], &instructions));
    }
    let source = get_associated_token_address(&creator.pubkey(), &mint.pubkey());
    let source_create = spl_associated_token_account::instruction::create_associated_token_account(&creator.pubkey(), &creator.pubkey(), &mint.pubkey(), &token_program);
    assert!(send(&mut svm, &creator, &[&creator], &[source_create]));
    let total = if full_delivery { 30_000_000_000_000u64 } else { 100 };
    assert!(send(&mut svm, &creator, &[&creator], &[spl_token::instruction::mint_to(&token_program, &mint.pubkey(), &source, &creator.pubkey(), &[], total).unwrap()]));

    let (drop, _) = Pubkey::find_program_address(&[b"community-drop-v1", protocol.pubkey().as_ref(), mint.pubkey().as_ref()], &program_id);
    let (snapshot_approval, _) = Pubkey::find_program_address(&[b"snapshot-approval-v1", protocol.pubkey().as_ref(), mint.pubkey().as_ref()], &program_id);
    let vault = get_associated_token_address(&drop, &mint.pubkey());
    let payment_a = Pubkey::find_program_address(&[b"community-pay-v1", drop.as_ref(), eligible_a.pubkey().as_ref()], &program_id).0;
    let payment_b = Pubkey::find_program_address(&[b"community-pay-v1", drop.as_ref(), eligible_b.pubkey().as_ref()], &program_id).0;
    let root_a = leaf(drop, eligible_a.pubkey(), 40, 0);
    let root_b = leaf(drop, eligible_b.pubkey(), 60, 1);
    let allocations: Vec<_> = if full_delivery {
        (0u64..28).map(|index| {
            let recipient = Pubkey::find_program_address(&[b"qa-community-recipient", &index.to_le_bytes()], &program_id).0;
            (recipient, total / 28 + u64::from(index < total % 28))
        }).collect()
    } else { vec![(eligible_a.pubkey(), 40), (eligible_b.pubkey(), 60)] };
    let levels = merkle_levels(allocations.iter().enumerate().map(|(index, (recipient, amount))| {
        leaf(drop, *recipient, *amount, index as u32)
    }).collect());
    let root = levels.last().unwrap()[0];
    let leaf_count = allocations.len() as u32;
    let migration_at = svm.get_sysvar::<Clock>().unix_timestamp;
    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    if window != 30*86400 {
        use anchor_lang::AccountSerialize;
        use funded_fee_router::instructions::agency_rules_v3::{write_rules,AgencyRules,POLICY_BASE,RULES_LEN};
        let (policy,bump)=Pubkey::find_program_address(&[b"mint-agency-policy-v3",mint.pubkey().as_ref()],&program_id);
        let saved=funded_fee_router::MintAgencyPolicyV3 {mint:mint.pubkey(),creator:creator.pubkey(),authority:protocol.pubkey(),
          protocol_units:[800_000,60_000,25_000,15_000,400_000,500_000,200_000],settled_lamports:0,paid_lamports:[0;8],withdrawn_lamports:[0;8],
          directed_units:[8_000_000,0,0],directed_released:[0;3],selected_agents:0,agent_spent:[0;3],completed_agents:0,
          last_promotion_at:0,promotion_sequence:0,promotion_recipient:protocol.pubkey(),config_revision:1,bump,
          remainder:[0;8],credit_base:[0;8],directed_ceiling:[0;3],directed_remainder:[0;3],directed_pool_base:0,
          agent_ceiling:[0;3],agent_remainder:[0;3],agent_pool_base:0};
        let mut bytes=vec![0;POLICY_BASE+RULES_LEN];saved.try_serialize(&mut &mut bytes[..]).unwrap();
        write_rules(&mut bytes,POLICY_BASE,AgencyRules{community_window_seconds:window,..AgencyRules::default()}).unwrap();
        svm.set_account(policy,solana_account::Account{lamports:10_000_000,data:bytes,owner:program_id,executable:false,rent_epoch:0}).unwrap();
    }

    let approve = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::ApproveCommunitySnapshot {
        merkle_root:root, snapshot_hash:[9; 32], migration_signature:[7; 64], migration_slot:1234,
        migration_at, total_amount:total, leaf_count,
    }.data(), funded_fee_router::accounts::ApproveCommunitySnapshot {
        app_owner:owner.pubkey(), protocol_authority:protocol.pubkey(), creator:creator.pubkey(),
        mint:mint.pubkey(), eligibility_mint:eligibility.pubkey(), approval:snapshot_approval,
        program:program_id, program_data, system_program:anchor_lang::system_program::ID,
    }.to_account_metas(None));
    let attacker = Keypair::new();
    svm.airdrop(&attacker.pubkey(), 10_000_000).unwrap();
    let mut unauthorized_approval = approve.clone();
    unauthorized_approval.accounts[0].pubkey = attacker.pubkey();
    assert!(!send(&mut svm, &attacker, &[&attacker], &[unauthorized_approval]));
    assert!(svm.get_account(&snapshot_approval).is_none());
    assert!(send(&mut svm, &owner, &[&owner], &[approve]));
    let mut initialize = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::InitializeCommunityDrop {
        merkle_root:root, snapshot_hash:[9; 32], migration_signature:[7; 64], migration_slot:1234, snapshot_slot:1234,
        migration_at, total_amount:total, leaf_count,
    }.data(), funded_fee_router::accounts::InitializeCommunityDrop {
        protocol_authority:protocol.pubkey(), creator:creator.pubkey(), app_owner:protocol.pubkey(), legacy_router, mint:mint.pubkey(), eligibility_mint:eligibility.pubkey(),
        drop, snapshot_approval, creator_token_account:source, vault_token_account:vault, token_program,
        associated_token_program:spl_associated_token_account::program::ID, system_program:anchor_lang::system_program::ID,
    }.to_account_metas(None));
    let source = if from_reward {
        let reward_vault = Pubkey::find_program_address(&[b"reward-vault-v1", protocol.pubkey().as_ref(), mint.pubkey().as_ref()], &program_id).0;
        let reserve = Pubkey::find_program_address(&[b"reward-reserve-v1", reward_vault.as_ref(), mint.pubkey().as_ref()], &program_id).0;
        let reward_token = get_associated_token_address(&reward_vault, &mint.pubkey());
        let init_reward = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::InitializeRewardVault {}.data(),
            funded_fee_router::accounts::InitializeRewardVault { authority:protocol.pubkey(), mint:mint.pubkey(), vault:reward_vault,
                legacy_router, system_program:anchor_lang::system_program::ID }.to_account_metas(None));
        assert!(send(&mut svm, &protocol, &[&protocol], &[init_reward]));
        let ata = spl_associated_token_account::instruction::create_associated_token_account_idempotent(
            &creator.pubkey(), &reward_vault, &mint.pubkey(), &token_program);
        let transfer = spl_token::instruction::transfer(&token_program, &source, &reward_token, &creator.pubkey(), &[], total).unwrap();
        assert!(send(&mut svm, &creator, &[&creator], &[ata, transfer]));
        initialize = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::InitializeCommunityDropFromRewardVault {
            merkle_root:root, snapshot_hash:[9;32], migration_signature:[7;64], migration_slot:1234, snapshot_slot:1234,
            migration_at, total_amount:total, leaf_count,
        }.data(), funded_fee_router::accounts::InitializeCommunityDropFromRewardVault {
            protocol_authority:protocol.pubkey(), creator:creator.pubkey(), app_owner:protocol.pubkey(), mint:mint.pubkey(),
            eligibility_mint:eligibility.pubkey(), reward_vault, reward_reserve:reserve, reward_vault_token_account:reward_token,
            drop, snapshot_approval, vault_token_account:vault, legacy_router, token_program,
            associated_token_program:spl_associated_token_account::program::ID, system_program:anchor_lang::system_program::ID,
        }.to_account_metas(None));
        reward_token
    } else { source };
    let setup = spl_associated_token_account::instruction::create_associated_token_account_idempotent(
        &creator.pubkey(), &drop, &mint.pubkey(), &token_program);
    assert!(!send(&mut svm, &creator, &[&creator, &protocol], &[initialize.clone()]));
    assert!(svm.get_account(&drop).is_none());
    // The remainder owner is fixed by the upgrade owner's approval, so the app_owner account passed here is ignored.
    let mut wrong_snapshot_initialize = initialize.clone();
    wrong_snapshot_initialize.data[40..72].fill(8);
    assert!(!send(&mut svm, &creator, &[&creator, &protocol], &[setup.clone(), wrong_snapshot_initialize]));
    assert!(svm.get_account(&drop).is_none());
    assert!(svm.get_account(&vault).is_none());
    assert!(send(&mut svm, &creator, &[&creator], &[setup.clone()]));
    let clean = svm.get_account(&vault).unwrap();
    for mode in 1..5 {
        let mut forged = clean.clone();
        let mut token = spl_token::state::Account::unpack(&forged.data).unwrap();
        use anchor_lang::solana_program::program_option::COption;
        match mode {
            1 => token.delegate = COption::Some(attacker.pubkey()),
            2 => token.close_authority = COption::Some(attacker.pubkey()),
            3 => token.mint = eligibility.pubkey(),
            _ => token.owner = attacker.pubkey(),
        }
        spl_token::state::Account::pack(token, &mut forged.data).unwrap();
        svm.set_account(vault, forged).unwrap();
        svm.expire_blockhash();
        assert!(!send(&mut svm, &creator, &[&creator, &protocol], &[initialize.clone()]));
        assert!(svm.get_account(&drop).is_none());
        assert_eq!(token_amount(&svm, source), total);
    }
    svm.set_account(vault, clean).unwrap();
    if donation {
        // A third party can transfer into the canonical ATA before the drop opens.
        let extra = spl_token::instruction::mint_to(&token_program,&mint.pubkey(),&source,&creator.pubkey(),&[],1).unwrap();
        let send_donation = spl_token::instruction::transfer(&token_program,&source,&vault,&creator.pubkey(),&[],1).unwrap();
        assert!(send(&mut svm,&creator,&[&creator],&[extra,send_donation]));
    }

    let alternate = Pubkey::new_unique();
    svm.set_account(alternate, svm.get_account(&vault).unwrap()).unwrap();
    let mut redirected = initialize.clone();
    redirected.accounts[if from_reward {10} else {9}].pubkey = alternate;
    assert!(!send(&mut svm, &creator, &[&creator, &protocol], &[redirected]));
    assert!(svm.get_account(&drop).is_none());
    assert_eq!(token_amount(&svm, source), total);
    svm.expire_blockhash();
    assert!(send(&mut svm, &creator, &[&creator, &protocol], &[setup, initialize]));
    assert_eq!(token_amount(&svm, source), 0);
    assert_eq!(token_amount(&svm, vault), total+u64::from(donation));
    if full_delivery {
        verify_sponsored_delivery(&mut svm, &protocol, mint.pubkey(), drop, vault, migration_at, &allocations, &levels);
        return;
    }

    let recipient_a_token = get_associated_token_address(&eligible_a.pubkey(), &mint.pubkey());
    let recipient_b_token = get_associated_token_address(&eligible_b.pubkey(), &mint.pubkey());
    let ineligible_token = get_associated_token_address(&ineligible.pubkey(), &mint.pubkey());
    for recipient in [&eligible_a, &eligible_b, &ineligible] {
        let create = spl_associated_token_account::instruction::create_associated_token_account(&creator.pubkey(), &recipient.pubkey(), &mint.pubkey(), &token_program);
        assert!(send(&mut svm, &creator, &[&creator], &[create]));
    }
    let claim_a = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::ClaimCommunityDrop { amount:40, leaf_index:0, proof:vec![root_b] }.data(),
        funded_fee_router::accounts::ClaimCommunityDrop { payer:creator.pubkey(), drop, recipient:eligible_a.pubkey(), mint:mint.pubkey(), vault_token_account:vault,
            recipient_token_account:recipient_a_token, payment:payment_a, token_program, system_program:anchor_lang::system_program::ID }.to_account_metas(None));
    assert!(send(&mut svm, &creator, &[&creator], &[claim_a.clone()]));
    assert_eq!(token_amount(&svm, recipient_a_token), 40);
    assert_eq!(token_amount(&svm, vault), 60+u64::from(donation));
    assert!(!send(&mut svm, &creator, &[&creator], &[system_instruction::transfer(&creator.pubkey(), &protocol.pubkey(), 1), claim_a]));
    assert_eq!(token_amount(&svm, recipient_a_token), 40);
    assert_eq!(token_amount(&svm, vault), 60+u64::from(donation));

    let invalid_payment = Pubkey::find_program_address(&[b"community-pay-v1", drop.as_ref(), ineligible.pubkey().as_ref()], &program_id).0;
    let invalid_claim = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::ClaimCommunityDrop { amount:60, leaf_index:1, proof:vec![root_a] }.data(),
        funded_fee_router::accounts::ClaimCommunityDrop { payer:creator.pubkey(), drop, recipient:ineligible.pubkey(), mint:mint.pubkey(), vault_token_account:vault,
            recipient_token_account:ineligible_token, payment:invalid_payment, token_program, system_program:anchor_lang::system_program::ID }.to_account_metas(None));
    assert!(!send(&mut svm, &creator, &[&creator], &[invalid_claim]));
    assert!(svm.get_account(&invalid_payment).is_none());
    assert_eq!(token_amount(&svm, ineligible_token), 0);
    assert_eq!(token_amount(&svm, vault), 60+u64::from(donation));

    let mut clock = svm.get_sysvar::<Clock>();
    clock.unix_timestamp = migration_at + window;
    svm.set_sysvar(&clock);
    let claim_b = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::ClaimCommunityDrop { amount:60, leaf_index:1, proof:vec![root_a] }.data(),
        funded_fee_router::accounts::ClaimCommunityDrop { payer:creator.pubkey(), drop, recipient:eligible_b.pubkey(), mint:mint.pubkey(), vault_token_account:vault,
            recipient_token_account:recipient_b_token, payment:payment_b, token_program, system_program:anchor_lang::system_program::ID }.to_account_metas(None));
    assert!(!send(&mut svm, &creator, &[&creator], &[claim_b]));
    assert!(svm.get_account(&payment_b).is_none());
    assert_eq!(token_amount(&svm, recipient_b_token), 0);
    assert_eq!(token_amount(&svm, vault), 60+u64::from(donation));

    let app_owner = owner.pubkey();
    let owner_token = get_associated_token_address(&app_owner, &mint.pubkey());
    let create_owner = spl_associated_token_account::instruction::create_associated_token_account(&creator.pubkey(), &app_owner, &mint.pubkey(), &token_program);
    assert!(send(&mut svm, &creator, &[&creator], &[create_owner]));
    let alternate_vault = Keypair::new();
    let create_alternate = [
        system_instruction::create_account(&creator.pubkey(), &alternate_vault.pubkey(), 2_500_000,
            spl_token::state::Account::LEN as u64, &token_program),
        spl_token::instruction::initialize_account3(&token_program, &alternate_vault.pubkey(), &mint.pubkey(), &drop).unwrap(),
    ];
    assert!(send(&mut svm, &creator, &[&creator, &alternate_vault], &create_alternate));
    assert!(send(&mut svm, &creator, &[&creator], &[spl_token::instruction::mint_to(
        &token_program, &mint.pubkey(), &alternate_vault.pubkey(), &creator.pubkey(), &[], 60).unwrap()]));
    let alternate_close = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::CloseCommunityDrop {}.data(),
        funded_fee_router::accounts::CloseCommunityDrop { caller:creator.pubkey(), drop, mint:mint.pubkey(),
            vault_token_account:alternate_vault.pubkey(), remainder_token_account:owner_token, token_program }.to_account_metas(None));
    assert!(!send(&mut svm, &creator, &[&creator], &[alternate_close]));
    assert_eq!(token_amount(&svm, vault), 60+u64::from(donation));
    let wrong_destination = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::CloseCommunityDrop {}.data(),
        funded_fee_router::accounts::CloseCommunityDrop { caller:creator.pubkey(), drop, mint:mint.pubkey(), vault_token_account:vault,
            remainder_token_account:source, token_program }.to_account_metas(None));
    assert!(!send(&mut svm, &creator, &[&creator], &[wrong_destination]));
    assert_eq!(token_amount(&svm, vault), 60+u64::from(donation));
    // The unclaimed remainder can never be closed out to the hot reward authority.
    let hot_token = get_associated_token_address(&protocol.pubkey(), &mint.pubkey());
    let create_hot = spl_associated_token_account::instruction::create_associated_token_account(&creator.pubkey(), &protocol.pubkey(), &mint.pubkey(), &token_program);
    assert!(send(&mut svm, &creator, &[&creator], &[create_hot]));
    let to_hot_key = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::CloseCommunityDrop {}.data(),
        funded_fee_router::accounts::CloseCommunityDrop { caller:creator.pubkey(), drop, mint:mint.pubkey(), vault_token_account:vault,
            remainder_token_account:hot_token, token_program }.to_account_metas(None));
    assert!(!send(&mut svm, &creator, &[&creator], &[to_hot_key]));
    assert_eq!(token_amount(&svm, vault), 60+u64::from(donation));
    let close = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::CloseCommunityDrop {}.data(),
        funded_fee_router::accounts::CloseCommunityDrop { caller:creator.pubkey(), drop, mint:mint.pubkey(), vault_token_account:vault,
            remainder_token_account:owner_token, token_program }.to_account_metas(None));
    assert!(send(&mut svm, &creator, &[&creator], &[close.clone()]));
    assert_eq!(token_amount(&svm, vault), 0);
    assert_eq!(token_amount(&svm, owner_token), 60+u64::from(donation));
    assert_eq!(token_amount(&svm, recipient_a_token), 40);
    assert!(!send(&mut svm, &creator, &[&creator], &[system_instruction::transfer(&creator.pubkey(), &protocol.pubkey(), 2), close]));
}

fn merkle_levels(leaves: Vec<[u8; 32]>) -> Vec<Vec<[u8; 32]>> {
    let mut levels = vec![leaves];
    while levels.last().unwrap().len() > 1 {
        let parents = levels.last().unwrap().chunks(2).map(|children| {
            match children {
                [left, right] if left <= right => hashv(&[left, right]).to_bytes(),
                [left, right] => hashv(&[right, left]).to_bytes(),
                [only] => *only,
                _ => unreachable!(),
            }
        }).collect();
        levels.push(parents);
    }
    levels
}

fn verify_sponsored_delivery(svm: &mut LiteSVM, payer: &Keypair, mint: Pubkey, drop: Pubkey, vault: Pubkey,
    migration_at: i64, allocations: &[(Pubkey, u64)], levels: &[Vec<[u8; 32]>]) {
    use anchor_lang::AccountDeserialize;
    let program_id = funded_fee_router::id();
    let token_program = spl_token::ID;
    let supply = |svm: &LiteSVM| spl_token::state::Mint::unpack(&svm.get_account(&mint).unwrap().data).unwrap().supply;
    let original_supply = supply(svm);
    let payer_before = svm.get_balance(&payer.pubkey()).unwrap();
    let mut vault_balance = token_amount(svm, vault);
    let mut paid = 0;
    for (index, &(recipient, amount)) in allocations.iter().enumerate() {
        let mut clock = svm.get_sysvar::<Clock>();
        clock.unix_timestamp = migration_at + 10 * index as i64;
        svm.set_sysvar(&clock);
        let proof = levels[..levels.len() - 1].iter().enumerate().filter_map(|(depth, level)| {
            level.get((index >> depth) ^ 1).copied()
        }).collect();
        let recipient_token = get_associated_token_address(&recipient, &mint);
        let payment = Pubkey::find_program_address(&[b"community-pay-v1", drop.as_ref(), recipient.as_ref()], &program_id).0;
        assert!(svm.get_account(&payment).is_none());
        assert!(svm.get_account(&recipient_token).is_none());
        let ata = spl_associated_token_account::instruction::create_associated_token_account_idempotent(
            &payer.pubkey(), &recipient, &mint, &token_program);
        let claim = Instruction::new_with_bytes(program_id,
            &funded_fee_router::instruction::ClaimCommunityDrop { amount, leaf_index:index as u32, proof }.data(),
            funded_fee_router::accounts::ClaimCommunityDrop { payer:payer.pubkey(), drop, recipient, mint,
                vault_token_account:vault, recipient_token_account:recipient_token, payment, token_program,
                system_program:anchor_lang::system_program::ID }.to_account_metas(None));
        assert!(send(svm, payer, &[payer], &[ata, claim.clone()]));
        vault_balance -= amount;
        paid += amount;
        assert_eq!(token_amount(svm, vault), vault_balance);
        assert_eq!(token_amount(svm, recipient_token), amount);
        let account = svm.get_account(&payment).unwrap();
        assert_eq!(account.owner, program_id);
        let receipt = funded_fee_router::CommunityPayment::try_deserialize(&mut &account.data[..]).unwrap();
        assert_eq!((receipt.drop, receipt.recipient, receipt.amount, receipt.leaf_index), (drop, recipient, amount, index as u32));
        assert_eq!(receipt.paid_at, clock.unix_timestamp);
        if index == 0 {
            svm.expire_blockhash();
            assert!(!send(svm, payer, &[payer], &[claim]));
            assert_eq!(token_amount(svm, vault), vault_balance);
            assert_eq!(token_amount(svm, recipient_token), amount);
        }
    }
    let payer_after = svm.get_balance(&payer.pubkey()).unwrap();
    assert!(payer_after >= 3_000_000_000 && payer_after < payer_before);
    assert_eq!(paid, original_supply);
    assert_eq!(supply(svm), original_supply);
    assert_eq!(vault_balance, 0);
    println!("COMMUNITY_28 local_clock_last_seconds=270 paid={paid} vault_final={vault_balance} payer_before={payer_before} payer_after={payer_after}");
}
