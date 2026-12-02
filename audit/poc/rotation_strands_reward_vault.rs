// PoC for F-03: after `rotate_authority`, uncommitted SOL in the previous
// authority's RewardVault cannot be committed to any new reward cycle.
//
// STATUS: written during a static review on a machine with no Rust toolchain.
// It has NOT been compiled or executed. Treat a compile error as a PoC bug, not
// as evidence for or against the finding. Existing test
// tests/protocol_guard/operator_handoff.rs (lines 60-61 and 74-76) already
// asserts the two negative paths this PoC extends.
//
// Install:  copy to contracts/funded-fee-router/programs/funded-fee-router/tests/audit_rotation_strands_vault.rs
// Build:    cargo build-sbf   (default features: legacy ID, 74-byte header)
// Run:      cargo test --test audit_rotation_strands_vault
use {
    anchor_lang::{prelude::Pubkey, solana_program::instruction::Instruction, InstructionData, ToAccountMetas},
    litesvm::LiteSVM,
    solana_keypair_lite::Keypair,
    solana_message_lite::{Message, VersionedMessage},
    solana_signer_lite::Signer,
    solana_transaction_lite::versioned::VersionedTransaction,
};
mod support;

fn send(svm: &mut LiteSVM, payer: &Keypair, signers: &[&Keypair], ixs: &[Instruction]) -> bool {
    let message = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(message), signers).unwrap();
    let ok = svm.send_transaction(tx).is_ok();
    svm.expire_blockhash();
    ok
}

#[test]
fn rotation_leaves_uncommitted_reward_vault_balance_unspendable() {
    let program_id = funded_fee_router::id();
    let mut svm = LiteSVM::new();
    svm.add_program(program_id, &support::program_bytes()).unwrap();
    let owner = Keypair::new(); // upgrade authority ("app owner")
    let old = Keypair::new(); // hot operator A
    let new = Keypair::new(); // successor operator B
    for k in [&owner, &old, &new] { svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap(); }
    let program_data = support::set_upgrade_owner(&mut svm, program_id, owner.pubkey());
    let (router, _) = Pubkey::find_program_address(&[b"funded-fee-router-v1"], &program_id);
    let sys = anchor_lang::system_program::ID;

    let init = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::Initialize {}.data(),
        funded_fee_router::accounts::Initialize { authority: old.pubkey(), app_owner: owner.pubkey(), router,
            program: program_id, program_data, system_program: sys }.to_account_metas(None));
    assert!(send(&mut svm, &old, &[&old, &owner], &[init]));

    // Reward vault + SOL reserve owned by operator A for an arbitrary coin key.
    let coin = Pubkey::new_unique();
    let vault = Pubkey::find_program_address(&[b"reward-vault-v1", old.pubkey().as_ref(), coin.as_ref()], &program_id).0;
    let reserve = Pubkey::find_program_address(&[b"reward-reserve-v1", vault.as_ref(), Pubkey::default().as_ref()], &program_id).0;
    let init_vault = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::InitializeRewardVault {}.data(),
        funded_fee_router::accounts::InitializeRewardVault { authority: old.pubkey(), mint: coin, vault,
            legacy_router: router, system_program: sys }.to_account_metas(None));
    let init_reserve = Instruction::new_with_bytes(program_id,
        &funded_fee_router::instruction::InitializeRewardReserve { asset_mint: Pubkey::default() }.data(),
        funded_fee_router::accounts::InitializeRewardReserve { authority: old.pubkey(), vault, reserve,
            legacy_router: router, system_program: sys }.to_account_metas(None));
    assert!(send(&mut svm, &old, &[&old], &[init_vault, init_reserve]));
    svm.airdrop(&vault, 5_000_000_000).unwrap(); // 5 SOL of fee budget, no cycle committed yet
    let vault_before = svm.get_account(&vault).unwrap().lamports;

    // Normal incident response: rotate A -> B (needs old, new and upgrade owner).
    let rotate = Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::RotateAuthority {}.data(),
        funded_fee_router::accounts::RotateAuthority { old_authority: old.pubkey(), new_authority: new.pubkey(),
            app_owner: owner.pubkey(), legacy_router: router, program: program_id, program_data }.to_account_metas(None));
    assert!(send(&mut svm, &old, &[&old, &new, &owner], &[rotate]));

    let create = |authority: &Keypair, vault_key: Pubkey, reserve_key: Pubkey, id: u8| {
        let cycle = Pubkey::find_program_address(&[b"reward-cycle-v1", vault_key.as_ref(), &[id; 32]], &program_id).0;
        Instruction::new_with_bytes(program_id, &funded_fee_router::instruction::CreateRewardCycle {
            cycle_id: [id; 32], merkle_root: [9; 32], asset_mint: Pubkey::default(), total_amount: 1_000_000_000,
            cutoff_at: 1, payout_at: 1, leaf_count: 1 }.data(),
            funded_fee_router::accounts::CreateRewardCycle { authority: authority.pubkey(), vault: vault_key,
                reserve: reserve_key, cycle, legacy_router: router, system_program: sys }.to_account_metas(None))
    };
    // A: still vault.authority, but no longer the router authority.
    assert!(!send(&mut svm, &old, &[&old], &[create(&old, vault, reserve, 1)]));
    // B: current router authority, but the vault PDA is derived from A, so seeds/has_one reject it.
    assert!(!send(&mut svm, &new, &[&new], &[create(&new, vault, reserve, 2)]));
    // B cannot adopt the old reserve either.
    let adopt = Instruction::new_with_bytes(program_id,
        &funded_fee_router::instruction::InitializeRewardReserve { asset_mint: Pubkey::new_unique() }.data(),
        funded_fee_router::accounts::InitializeRewardReserve { authority: new.pubkey(), vault, reserve,
            legacy_router: router, system_program: sys }.to_account_metas(None));
    assert!(!send(&mut svm, &new, &[&new], &[adopt]));

    // Result: balance untouched and unreachable by every operator-facing instruction.
    assert_eq!(svm.get_account(&vault).unwrap().lamports, vault_before);
}
