use super::*;
use anchor_lang::solana_program::{instruction::AccountMeta, program_option::COption, program_pack::Pack};
use anchor_lang::{AccountDeserialize, AccountSerialize, Discriminator};
use anchor_spl::{associated_token::get_associated_token_address_with_program_id as ata, token::spl_token};
use funded_fee_router::{accounts, instruction, MintAgencyPolicyV3, MintTokenLedgerV3, RewardReserve, RewardVault};
use solana_account::Account;

fn ix(data: impl InstructionData, accounts: impl ToAccountMetas) -> Instruction {
    Instruction::new_with_bytes(funded_fee_router::id(), &data.data(), accounts.to_account_metas(None))
}
fn pda(seeds: &[&[u8]]) -> (Pubkey, u8) {
    Pubkey::find_program_address(seeds, &funded_fee_router::id())
}
fn store(f: &mut Fixture, key: Pubkey, owner: Pubkey, data: Vec<u8>) {
    let rent = f.svm.minimum_balance_for_rent_exemption(data.len());
    f.svm.set_account(key, Account { lamports: rent, data, owner, executable: false, rent_epoch: 0 }).unwrap();
}
fn put<T: AccountSerialize>(f: &mut Fixture, key: Pubkey, state: &T) {
    let mut data = vec![];
    state.try_serialize(&mut data).unwrap();
    store(f, key, f.program_id, data);
}
fn blank<T: AccountDeserialize + Discriminator>(space: usize) -> T {
    let mut data = vec![0; 8 + space];
    data[..8].copy_from_slice(T::DISCRIMINATOR);
    T::try_deserialize(&mut data.as_slice()).unwrap()
}
fn token(f: &mut Fixture, address: Pubkey, mint: Pubkey, owner: Pubkey, amount: u64) {
    let state = spl_token::state::Account {
        mint,
        owner,
        amount,
        delegate: COption::None,
        state: spl_token::state::AccountState::Initialized,
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: COption::None,
    };
    let mut data = vec![0; spl_token::state::Account::LEN];
    spl_token::state::Account::pack(state, &mut data).unwrap();
    store(f, address, spl_token::ID, data);
}
fn mint(f: &mut Fixture) -> Pubkey {
    let key = Pubkey::new_unique();
    let mut data = vec![0; spl_token::state::Mint::LEN];
    spl_token::state::Mint::pack(
        spl_token::state::Mint {
            mint_authority: COption::None,
            supply: 1_000,
            decimals: 6,
            is_initialized: true,
            freeze_authority: COption::None,
        },
        &mut data,
    )
    .unwrap();
    store(f, key, spl_token::ID, data);
    key
}
fn units(f: &Fixture, key: Pubkey) -> u64 {
    spl_token::state::Account::unpack(&f.svm.get_account(&key).unwrap().data).unwrap().amount
}
fn protected(f: &mut Fixture, creator: &Keypair) -> (Pubkey, Pubkey) {
    let coin = Keypair::new();
    let mint = coin.pubkey();
    let policy = pda(&[funded_fee_router::MINT_POLICY_V3_SEED, mint.as_ref()]).0;
    let init = ix(
        instruction::InitializeProtectedMintV3 {
            protocol_units: [2_000_000, 0, 0, 0, 0, 0],
            directed_units: [0, 8_000_000, 0],
        },
        accounts::InitializeProtectedMintV3 {
            authority: f.operator.pubkey(),
            creator: creator.pubkey(),
            mint,
            legacy_router: f.legacy_router,
            router: pda(&[funded_fee_router::MINT_ROUTER_V3_SEED, mint.as_ref()]).0,
            policy,
            system_program: anchor_lang::system_program::ID,
        },
    );
    assert!(send(&mut f.svm, creator, &[creator, &coin, &f.operator], &[init]));
    (mint, policy)
}
fn agency(f: &mut Fixture, creator: Pubkey) -> (Pubkey, Pubkey) {
    let mint = Pubkey::new_unique();
    let (policy, bump) = pda(&[b"mint-agency-policy-v3", mint.as_ref()]);
    let mut state: MintAgencyPolicyV3 = blank(MintAgencyPolicyV3::INIT_SPACE);
    state.mint = mint;
    state.creator = creator;
    state.authority = f.operator.pubkey();
    state.bump = bump;
    state.protocol_units = [2_000_000, 0, 0, 0, 0, 0, 0];
    state.directed_units = [0, 8_000_000, 0];
    state.paid_lamports[1] = 500;
    state.settled_lamports = 500;
    put(f, policy, &state);
    (mint, policy)
}
fn automation(f: &Fixture, creator: Pubkey, mint: Pubkey, policy: Pubkey, recipient: Pubkey) -> Instruction {
    let mut action = ix(
        instruction::InitializeMintAutomationV3 { recipients: [recipient; 4] },
        accounts::InitializeMintAutomationV3 {
            authority: f.operator.pubkey(),
            creator,
            mint,
            policy,
            automation: pda(&[b"mint-automation-v3", mint.as_ref()]).0,
            legacy_router: f.legacy_router,
            system_program: anchor_lang::system_program::ID,
        },
    );
    action.accounts[1].is_signer = true;
    action
}

#[test]
fn immutable_automation_requires_creator_consent() {
    for is_agency in [false, true] {
        let mut f = fixture();
        let op = f.operator.insecure_clone();
        let creator = Keypair::new();
        f.svm.airdrop(&creator.pubkey(), 50_000_000).unwrap();
        let (mint, policy) = if is_agency { agency(&mut f, creator.pubkey()) } else { protected(&mut f, &creator) };
        let recipient = Pubkey::new_unique();
        let action = automation(&f, creator.pubkey(), mint, policy, recipient);
        let address = action.accounts[5].pubkey;
        let mut unsigned = action.clone();
        unsigned.accounts[1].is_signer = false;
        assert!(!send(&mut f.svm, &op, &[&op], &[unsigned]), "operator fixed recipients without creator consent");
        assert!(f.svm.get_account(&address).is_none());
        assert!(send(&mut f.svm, &op, &[&op, &creator], &[action.clone()]));
        assert!(!send(&mut f.svm, &op, &[&op, &creator], &[action]));
    }
}

fn uncapped_ops(token_path: bool, approval_test: bool, is_agency: bool) {
    let mut f = fixture();
    let op = f.operator.insecure_clone();
    let creator = Keypair::new();
    f.svm.airdrop(&creator.pubkey(), 50_000_000).unwrap();
    let recipient = Pubkey::new_unique();
    f.svm.airdrop(&recipient, 1_000_000).unwrap();
    let guard = configure(&f, f.owner.pubkey(), f.guardian.pubkey(), 1_000_000);
    assert!(send(&mut f.svm, &f.owner, &[&f.owner], &[guard]));
    let (mint, policy) = if is_agency { agency(&mut f, creator.pubkey()) } else { protected(&mut f, &creator) };
    let init = automation(&f, creator.pubkey(), mint, policy, recipient);
    assert!(send(&mut f.svm, &op, &[&op, &creator], &[init]));
    let auto = pda(&[b"mint-automation-v3", mint.as_ref()]).0;
    let id = [77; 32];
    let system_program = anchor_lang::system_program::ID;
    let authority = op.pubkey();
    let legacy_router = f.legacy_router;
    let creator_key = creator.pubkey();
    let vault = pda(&[funded_fee_router::MINT_VAULT_V3_SEED, mint.as_ref(), &[1]]).0;
    let (mut approve, mut pay, tracked) = if token_path {
        let quote = mint_token_setup(&mut f, mint, policy, 1);
        let ledger = pda(&[funded_fee_router::MINT_TOKEN_LEDGER_V3_SEED, mint.as_ref(), quote.as_ref()]).0;
        let source = ata(&vault, &quote, &spl_token::ID);
        let destination = ata(&recipient, &quote, &spl_token::ID);
        token(&mut f, source, quote, vault, 500);
        token(&mut f, destination, quote, recipient, 0);
        let approval = pda(&[funded_fee_router::MINT_TOKEN_APPROVAL_V3_SEED, mint.as_ref(), quote.as_ref(), &id]).0;
        let withdrawal = pda(&[funded_fee_router::MINT_TOKEN_WITHDRAWAL_V3_SEED, mint.as_ref(), quote.as_ref(), &id]).0;
        (
            ix(
                instruction::ApproveProtectedTokenWithdrawalV3 {
                    withdrawal_id: id,
                    category: 1,
                    beneficiary: 3,
                    amount: 100,
                },
                accounts::ApproveProtectedTokenWithdrawalV3 {
                    authority,
                    creator: creator_key,
                    mint,
                    quote_mint: quote,
                    legacy_router,
                    policy,
                    recipient,
                    approval,
                    system_program,
                },
            ),
            ix(
                instruction::DisburseProtectedMintTokenV3 {
                    withdrawal_id: id,
                    category: 1,
                    beneficiary: 3,
                    amount: 100,
                    holder_amount: 0,
                },
                accounts::DisburseProtectedMintTokenV3 {
                    authority,
                    creator: creator_key,
                    mint,
                    quote_mint: quote,
                    legacy_router,
                    policy,
                    ledger,
                    vault,
                    vault_token: source,
                    recipient_owner: recipient,
                    recipient_token: destination,
                    approval,
                    withdrawal,
                    token_program: spl_token::ID,
                    system_program,
                },
            ),
            vec![ledger, source, destination, approval, withdrawal],
        )
    } else {
        f.svm.airdrop(&vault, 1_000_000).unwrap();
        let approval = pda(&[funded_fee_router::MINT_APPROVAL_V3_SEED, mint.as_ref(), &id]).0;
        let withdrawal = pda(&[funded_fee_router::MINT_WITHDRAWAL_V3_SEED, mint.as_ref(), &id]).0;
        (
            ix(
                instruction::ApproveAgencyWithdrawalV3 { withdrawal_id: id, category: 1, beneficiary: 3, amount: 100 },
                accounts::ApproveAgencyWithdrawalV3 {
                    authority,
                    creator: creator_key,
                    mint,
                    legacy_router,
                    policy,
                    recipient,
                    approval,
                    system_program,
                },
            ),
            ix(
                instruction::DisburseAgencyMintV3 {
                    withdrawal_id: id,
                    category: 1,
                    beneficiary: 3,
                    amount: 100,
                    holder_amount: 0,
                },
                accounts::DisburseAgencyMintV3 {
                    authority,
                    creator: creator_key,
                    mint,
                    legacy_router,
                    policy,
                    vault,
                    recipient,
                    approval,
                    withdrawal,
                    system_program,
                },
            ),
            vec![policy, vault, recipient, approval, withdrawal, legacy_router],
        )
    };
    for action in [&mut approve, &mut pay] {
        action.accounts[1].is_signer = false;
        action.accounts.push(AccountMeta::new_readonly(auto, false));
    }
    if approval_test {
        assert!(!send(&mut f.svm, &op, &[&op], &[approve.clone()]), "uncapped operations approval needs creator");
    }
    approve.accounts[1].is_signer = true;
    assert!(send(&mut f.svm, &op, &[&op, &creator], &[approve]));
    if !token_path {
        pay.accounts[3].is_writable = true;
    }
    set_time(&mut f.svm, START + funded_fee_router::AUTOMATION_WITHDRAWAL_REVIEW_DELAY_SECONDS);
    let before: Vec<_> = tracked.iter().map(|k| f.svm.get_account(k)).collect();
    assert!(!send(&mut f.svm, &op, &[&op], &[pay.clone()]), "delay alone must not enable uncapped operations");
    assert_eq!(tracked.iter().map(|k| f.svm.get_account(k)).collect::<Vec<_>>(), before);
    pay.accounts[1].is_signer = true;
    if !token_path {
        pay.accounts[3].is_writable = true;
    }
    assert!(send(&mut f.svm, &op, &[&op, &creator], &[pay.clone()]));
    assert!(!send(&mut f.svm, &op, &[&op, &creator], &[pay]));
}
fn mint_token_setup(f: &mut Fixture, coin: Pubkey, policy: Pubkey, category: usize) -> Pubkey {
    let quote = mint(f);
    let (ledger, bump) = pda(&[funded_fee_router::MINT_TOKEN_LEDGER_V3_SEED, coin.as_ref(), quote.as_ref()]);
    let init = ix(
        instruction::InitializeTokenLedgerV3 {},
        accounts::InitializeTokenLedgerV3 {
            authority: f.operator.pubkey(),
            mint: coin,
            quote_mint: quote,
            legacy_router: f.legacy_router,
            policy,
            ledger,
            system_program: anchor_lang::system_program::ID,
        },
    );
    let op = f.operator.insecure_clone();
    assert!(send(&mut f.svm, &op, &[&op], &[init]));
    // Seed a settled budget; the actual approval/disbursement instructions execute in SBF.
    let mut state: MintTokenLedgerV3 =
        MintTokenLedgerV3::try_deserialize(&mut f.svm.get_account(&ledger).unwrap().data.as_slice()).unwrap();
    state.paid[category] = 500;
    state.settled = 500;
    state.bump = bump;
    put(f, ledger, &state);
    quote
}
#[test]
fn token_operations_approval_requires_creator() {
    for agency in [false, true] {
        uncapped_ops(true, true, agency);
    }
}
#[test]
fn token_operations_payment_requires_creator_even_after_delay() {
    for agency in [false, true] {
        uncapped_ops(true, false, agency);
    }
}
#[test]
fn agency_operations_approval_requires_creator() {
    uncapped_ops(false, true, true);
}
#[test]
fn agency_operations_payment_requires_creator_even_after_delay() {
    uncapped_ops(false, false, true);
}

#[test]
fn reward_funding_rejects_noncanonical_token_accounts() {
    for category in [0, 5] {
        let mut f = fixture();
        let op = f.operator.insecure_clone();
        let creator = Keypair::new();
        f.svm.airdrop(&creator.pubkey(), 50_000_000).unwrap();
        let (coin, policy) = protected(&mut f, &creator);
        let quote = mint_token_setup(&mut f, coin, policy, category as usize);
        let (reward, bump) = pda(&[funded_fee_router::REWARD_VAULT_SEED, op.pubkey().as_ref(), coin.as_ref()]);
        put(&mut f, reward, &RewardVault { authority: op.pubkey(), mint: coin, bump });
        let vault = pda(&[funded_fee_router::MINT_VAULT_V3_SEED, coin.as_ref(), &[category]]).0;
        let source = ata(&vault, &quote, &spl_token::ID);
        let canonical = ata(&reward, &quote, &spl_token::ID);
        let wrong = Pubkey::new_unique();
        token(&mut f, source, quote, vault, 500);
        token(&mut f, canonical, quote, reward, 0);
        token(&mut f, wrong, quote, reward, 0);
        let id = [category + 90; 32];
        let mut pay = ix(
            instruction::DisburseProtectedMintTokenV3 {
                withdrawal_id: id,
                category,
                beneficiary: if category == 0 { 1 } else { 7 },
                amount: 100,
                holder_amount: if category == 0 { 100 } else { 0 },
            },
            accounts::DisburseProtectedMintTokenV3 {
                authority: op.pubkey(),
                creator: creator.pubkey(),
                mint: coin,
                quote_mint: quote,
                legacy_router: f.legacy_router,
                policy,
                ledger: pda(&[funded_fee_router::MINT_TOKEN_LEDGER_V3_SEED, coin.as_ref(), quote.as_ref()]).0,
                vault,
                vault_token: source,
                recipient_owner: reward,
                recipient_token: wrong,
                approval: pda(&[funded_fee_router::MINT_TOKEN_APPROVAL_V3_SEED, coin.as_ref(), quote.as_ref(), &id]).0,
                withdrawal: pda(&[
                    funded_fee_router::MINT_TOKEN_WITHDRAWAL_V3_SEED,
                    coin.as_ref(),
                    quote.as_ref(),
                    &id,
                ])
                .0,
                token_program: spl_token::ID,
                system_program: anchor_lang::system_program::ID,
            },
        );
        pay.accounts[1].is_signer = true;
        assert!(!send(&mut f.svm, &op, &[&op, &creator], &[pay.clone()]), "reward funds stranded outside ATA");
        assert_eq!((units(&f, source), units(&f, wrong)), (500, 0));
        pay.accounts[10].pubkey = canonical;
        assert!(send(&mut f.svm, &op, &[&op, &creator], &[pay]));
        assert_eq!((units(&f, source), units(&f, canonical)), (400, 100));
    }
}

#[test]
fn successor_can_reserve_historical_sol_surplus_without_touching_commitments() {
    let mut f = fixture();
    let old = f.operator.insecure_clone();
    let successor = Keypair::new();
    let guard = configure(&f, f.owner.pubkey(), f.guardian.pubkey(), 1_000);
    assert!(send(&mut f.svm, &f.owner, &[&f.owner], &[guard]));
    f.svm.airdrop(&successor.pubkey(), 50_000_000).unwrap();
    let recipient = Pubkey::new_unique();
    f.svm.airdrop(&recipient, 1_000_000).unwrap();
    let first = create_cycle(&f, 81, leaf([81; 32], recipient, 600), 600, START + DAY, true);
    assert!(send(&mut f.svm, &old, &[&old], &[first]));
    let rotate = ix(
        instruction::RotateAuthority {},
        accounts::RotateAuthority {
            old_authority: old.pubkey(),
            new_authority: successor.pubkey(),
            app_owner: f.owner.pubkey(),
            legacy_router: f.legacy_router,
            program: f.program_id,
            program_data: f.program_data,
        },
    );
    assert!(send(&mut f.svm, &old, &[&old, &successor, &f.owner], &[rotate]));
    let mut commit = create_cycle(&f, 82, leaf([82; 32], recipient, 99_999_400), 99_999_400, START + DAY, true);
    commit.accounts[0].pubkey = successor.pubkey();
    let mut stale = commit.clone();
    stale.accounts[0].pubkey = old.pubkey();
    assert!(!send(&mut f.svm, &old, &[&old], &[stale]));
    let stop = pause(&f, f.guardian.pubkey(), true);
    assert!(send(&mut f.svm, &f.guardian, &[&f.guardian], &[stop]));
    assert!(!send(&mut f.svm, &successor, &[&successor], &[commit.clone()]));
    let resume = pause(&f, f.owner.pubkey(), false);
    assert!(send(&mut f.svm, &f.owner, &[&f.owner], &[resume]));
    assert!(send(&mut f.svm, &successor, &[&successor], &[commit]));
    assert_eq!(outstanding(&f.svm, f.reserve), 100_000_000);
    let mut excess = create_cycle(&f, 83, [83; 32], 1, START + DAY, true);
    excess.accounts[0].pubkey = successor.pubkey();
    assert!(!send(&mut f.svm, &successor, &[&successor], &[excess]));
    set_time(&mut f.svm, START + DAY);
    for (id, amount) in [(81, 600), (82, 99_999_400)] {
        let mut pay = payout(&f, id, recipient, amount);
        pay.accounts[0].pubkey = successor.pubkey();
        assert!(send(&mut f.svm, &successor, &[&successor], &[pay]));
    }
    assert_eq!(outstanding(&f.svm, f.reserve), 0);
    assert_eq!(f.svm.get_balance(&recipient).unwrap(), 101_000_000);
}

#[test]
fn successor_can_reserve_historical_token_surplus() {
    let mut f = fixture();
    let old = f.operator.insecure_clone();
    let successor = Keypair::new();
    f.svm.airdrop(&successor.pubkey(), 50_000_000).unwrap();
    let quote = mint(&mut f);
    let vault = f.vault;
    let (reserve, bump) = pda(&[funded_fee_router::REWARD_RESERVE_SEED, vault.as_ref(), quote.as_ref()]);
    put(&mut f, reserve, &RewardReserve { vault, asset_mint: quote, outstanding: 0, bump });
    let custody = ata(&vault, &quote, &spl_token::ID);
    token(&mut f, custody, quote, vault, 1_000);
    let recipient = Pubkey::new_unique();
    let destination = ata(&recipient, &quote, &spl_token::ID);
    token(&mut f, destination, quote, recipient, 0);
    let commit = |who: Pubkey, id: u8, amount: u64| {
        let cycle_id = [id; 32];
        let root = hashv(&[
            b"funded-reward-leaf-v1",
            &cycle_id,
            recipient.as_ref(),
            quote.as_ref(),
            &amount.to_le_bytes(),
            &0u32.to_le_bytes(),
        ])
        .to_bytes();
        ix(
            instruction::CreateRewardCycleToken {
                cycle_id,
                merkle_root: root,
                asset_mint: quote,
                total_amount: amount,
                cutoff_at: START,
                payout_at: START + DAY,
                leaf_count: 1,
            },
            accounts::CreateRewardCycleToken {
                authority: who,
                vault,
                reserve,
                cycle: pda(&[funded_fee_router::REWARD_CYCLE_SEED, vault.as_ref(), &cycle_id]).0,
                token_mint: quote,
                vault_token_account: custody,
                legacy_router: f.legacy_router,
                system_program: anchor_lang::system_program::ID,
            },
        )
    };
    assert!(send(&mut f.svm, &old, &[&old], &[commit(old.pubkey(), 84, 600u64)]));
    let rotate = ix(
        instruction::RotateAuthority {},
        accounts::RotateAuthority {
            old_authority: old.pubkey(),
            new_authority: successor.pubkey(),
            app_owner: f.owner.pubkey(),
            legacy_router: f.legacy_router,
            program: f.program_id,
            program_data: f.program_data,
        },
    );
    assert!(send(&mut f.svm, &old, &[&old, &successor, &f.owner], &[rotate]));
    assert!(!send(&mut f.svm, &old, &[&old], &[commit(old.pubkey(), 85, 400)]));
    assert!(!send(&mut f.svm, &successor, &[&successor], &[commit(successor.pubkey(), 86, 401)]));
    assert!(send(&mut f.svm, &successor, &[&successor], &[commit(successor.pubkey(), 85, 400)]));
    set_time(&mut f.svm, START + DAY);
    for (id, amount) in [(84, 600), (85, 400)] {
        let cycle = pda(&[funded_fee_router::REWARD_CYCLE_SEED, vault.as_ref(), &[id; 32]]).0;
        let mut pay = ix(
            instruction::PayoutRewardToken { amount, leaf_index: 0, proof: vec![] },
            accounts::PayoutRewardToken {
                payer: successor.pubkey(),
                vault,
                reserve,
                cycle,
                recipient,
                asset_mint: quote,
                vault_token_account: custody,
                recipient_token_account: destination,
                payment: pda(&[funded_fee_router::REWARD_PAYMENT_SEED, cycle.as_ref(), recipient.as_ref()]).0,
                token_program: spl_token::ID,
                system_program: anchor_lang::system_program::ID,
            },
        );
        pay.accounts.push(AccountMeta::new_readonly(f.legacy_router, false));
        assert!(send(&mut f.svm, &successor, &[&successor], &[pay]));
    }
    assert_eq!((units(&f, custody), units(&f, destination)), (0, 1_000));
}

#[test]
fn successor_can_initialize_historical_reserves() {
    for token_path in [false, true] {
        let mut f = fixture();
        let old = f.operator.insecure_clone();
        let successor = Keypair::new();
        f.svm.airdrop(&successor.pubkey(), 50_000_000).unwrap();
        let vault = f.vault;
        let asset = if token_path { mint(&mut f) } else { Pubkey::default() };
        let (reserve, _) = pda(&[funded_fee_router::REWARD_RESERVE_SEED, vault.as_ref(), asset.as_ref()]);
        let custody = ata(&vault, &asset, &spl_token::ID);
        if token_path {
            token(&mut f, custody, asset, vault, 500);
        }
        f.svm
            .set_account(
                reserve,
                Account {
                    lamports: 0,
                    data: vec![],
                    owner: anchor_lang::system_program::ID,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
        let rotate = ix(
            instruction::RotateAuthority {},
            accounts::RotateAuthority {
                old_authority: old.pubkey(),
                new_authority: successor.pubkey(),
                app_owner: f.owner.pubkey(),
                legacy_router: f.legacy_router,
                program: f.program_id,
                program_data: f.program_data,
            },
        );
        assert!(send(&mut f.svm, &old, &[&old, &successor, &f.owner], &[rotate]));
        let initialize = |authority| {
            ix(
                instruction::InitializeRewardReserve { asset_mint: asset },
                accounts::InitializeRewardReserve {
                    authority,
                    vault,
                    reserve,
                    legacy_router: f.legacy_router,
                    system_program: anchor_lang::system_program::ID,
                },
            )
        };
        assert!(!send(&mut f.svm, &old, &[&old], &[initialize(old.pubkey())]));
        assert!(send(&mut f.svm, &successor, &[&successor], &[initialize(successor.pubkey())]));
        assert_eq!(outstanding(&f.svm, reserve), 0);
        assert!(!send(&mut f.svm, &successor, &[&successor], &[initialize(successor.pubkey())]));
        assert_eq!(outstanding(&f.svm, reserve), 0);
    }
}
