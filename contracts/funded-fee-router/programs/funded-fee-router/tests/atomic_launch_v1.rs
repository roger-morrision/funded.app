//! Executes the actual Funded Anchor entrypoint in LiteSVM. Pump is deliberately
//! replaced by a strict no-op SBF fixture: these tests establish Funded account
//! serialization and transaction rollback, not compatibility with live Pump.
#![cfg(feature = "devnet-v3-program")]
use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::instruction::{AccountMeta, Instruction},
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
    funded_fee_router::instructions::{
        agency_policy_v3::{AGENCY_CONFIG_SEED, AGENCY_POLICY_SEED},
        agency_rules_v3::{read_rules, AgencyRules, POLICY_BASE, RULES_LEN},
        atomic_launch_v1::{decode, KeyMeta},
    },
    litesvm::LiteSVM,
    solana_keypair_lite::Keypair,
    solana_message_lite::{Message, VersionedMessage},
    solana_signer_lite::Signer,
    solana_transaction_lite::versioned::VersionedTransaction,
    std::str::FromStr,
};
mod support;

const PROTOCOL_UNITS: [u32; 7] = [800_000, 60_000, 25_000, 15_000, 400_000, 500_000, 200_000];
const CREATOR_BALANCE: u64 = 1_000_000_000;
const TRANSFER: u64 = 20_000_000;

struct Fixture {
    svm: LiteSVM,
    payer: Keypair,
    fee_payer: Keypair,
    creator: Keypair,
    mint: Keypair,
    keys: Vec<KeyMeta>,
    payload: Vec<u8>,
}

impl Fixture {
    fn new() -> Self {
        let program = funded_fee_router::id();
        let mut svm = LiteSVM::new();
        svm.add_program(program, &support::program_bytes()).unwrap();
        let payer = Keypair::new_from_array([4; 32]);
        let fee_payer = Keypair::new_from_array([6; 32]);
        let creator = Keypair::new_from_array([3; 32]);
        let mint = Keypair::new_from_array([2; 32]);
        svm.airdrop(&payer.pubkey(), CREATOR_BALANCE).unwrap();
        svm.airdrop(&fee_payer.pubkey(), CREATOR_BALANCE).unwrap();
        svm.airdrop(&creator.pubkey(), CREATOR_BALANCE).unwrap();
        // The real Pump would create the mint; only a signer account is needed
        // by this scoped no-op fixture, so provision a synthetic system account.
        svm.airdrop(&mint.pubkey(), 1_000_000).unwrap();
        let program_data = support::set_upgrade_owner(&mut svm, program, payer.pubkey());
        let pda = |seeds: &[&[u8]]| Pubkey::find_program_address(seeds, &program).0;
        let legacy_router = pda(&[funded_fee_router::SEED]);
        let config = pda(&[AGENCY_CONFIG_SEED]);
        let router = pda(&[funded_fee_router::MINT_ROUTER_V3_SEED, mint.pubkey().as_ref()]);
        let policy = pda(&[AGENCY_POLICY_SEED, mint.pubkey().as_ref()]);
        let initialize = Instruction::new_with_bytes(program,
            &funded_fee_router::instruction::Initialize {}.data(),
            funded_fee_router::accounts::Initialize {
                authority: payer.pubkey(), app_owner: payer.pubkey(), router: legacy_router,
                program, program_data, system_program: anchor_lang::system_program::ID,
            }.to_account_metas(None));
        let configure = Instruction::new_with_bytes(program,
            &funded_fee_router::instruction::InitializeAgencyConfigV3 {
                units: PROTOCOL_UNITS, recipient: payer.pubkey(),
            }.data(),
            funded_fee_router::accounts::InitializeAgencyConfigV3 {
                authority: payer.pubkey(), legacy_router, config,
                system_program: anchor_lang::system_program::ID,
            }.to_account_metas(None));
        let message = Message::new_with_blockhash(&[initialize, configure], Some(&payer.pubkey()), &svm.latest_blockhash());
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[&payer]).unwrap();
        svm.send_transaction(tx).expect("initialize actual router and agency config");

        let json: serde_json::Value = serde_json::from_str(include_str!(concat!(env!("CARGO_MANIFEST_DIR"),
            "/../../../../tests/fixtures/atomic-launch-codec-v1.json"))).unwrap();
        let raw = json["payload"].as_str().unwrap();
        let mut payload: Vec<u8> = (0..raw.len()).step_by(2)
            .map(|i| u8::from_str_radix(&raw[i..i + 2], 16).unwrap()).collect();
        payload[10] = 1; // The actual initialized config revision is one.
        let mut keys: Vec<KeyMeta> = json["keys"].as_array().unwrap().iter().map(|row| KeyMeta {
            key: Pubkey::from_str(row["pubkey"].as_str().unwrap()).unwrap(),
            signer: row["isSigner"].as_bool().unwrap(),
            writable: row["isWritable"].as_bool().unwrap(),
        }).collect();
        for (entry, key) in keys.iter_mut().zip([
            payer.pubkey(), creator.pubkey(), mint.pubkey(), legacy_router,
            config, router, policy, anchor_lang::system_program::ID,
        ]) { entry.key = key; }
        assert!(keys.iter().all(|k| k.key != fee_payer.pubkey()),
            "fee payer must not globally elevate any decoded context signer");
        let default_mock = concat!(env!("CARGO_MANIFEST_DIR"),
            "/../../../../tests/fixtures/atomic-pump-noop/target/deploy/atomic_pump_noop.so");
        let mock_path = std::env::var("ATOMIC_PUMP_NOOP_TEST_SO").unwrap_or_else(|_| default_mock.to_string());
        svm.add_program(keys[8].key, &std::fs::read(mock_path).expect("build the offline atomic-pump-noop SBF fixture")).unwrap();
        svm.airdrop(&keys[9].key, 1_000_000).unwrap();
        Self { svm, payer, fee_payer, creator, mint, keys, payload }
    }

    fn transaction(&self, payload: Vec<u8>) -> VersionedTransaction {
        let ix = Instruction::new_with_bytes(funded_fee_router::id(),
            &funded_fee_router::instruction::LaunchAtomicV1 { payload }.data(),
            self.keys.iter().map(|k| AccountMeta {
                pubkey: k.key, is_signer: k.signer, is_writable: k.writable,
            }).collect());
        // A separate payer makes the creator balance an exact rollback check:
        // transaction fees are charged to payer even when execution fails.
        let message = Message::new_with_blockhash(&[ix], Some(&self.fee_payer.pubkey()), &self.svm.latest_blockhash());
        VersionedTransaction::try_new(VersionedMessage::Legacy(message),
            &[&self.fee_payer, &self.creator, &self.mint]).unwrap()
    }
}

#[test]
fn actual_atomic_handler_serializes_policy_initializes_router_and_transfers_fee() {
    let mut f = Fixture::new();
    let recipient_before = f.svm.get_balance(&f.keys[9].key).unwrap();
    let creator_before = f.svm.get_balance(&f.creator.pubkey()).unwrap();
    let tx = f.transaction(f.payload.clone());
    let result = f.svm.send_transaction(tx).expect("actual atomic Anchor entrypoint must succeed");
    assert!(result.logs.iter().any(|line| line.contains("ATOMIC_TEST_PUMP_CREATE_V2_ACCEPTED")));
    let router = f.svm.get_account(&f.keys[5].key).unwrap();
    assert_eq!(router.owner, funded_fee_router::id());
    assert_eq!(router.data.len(), funded_fee_router::MINT_ROUTER_V3_DATA_LEN);
    assert_eq!(&router.data[..8], funded_fee_router::MINT_ROUTER_V3_MAGIC);
    assert_eq!(router.data[8], funded_fee_router::MINT_ROUTER_V3_VERSION);
    assert_eq!(&router.data[9..41], &funded_fee_router::POLICY_HASH);
    assert_eq!(&router.data[41..73], f.payer.pubkey().as_ref());
    assert_eq!(&router.data[73..105], f.mint.pubkey().as_ref());
    let account = f.svm.get_account(&f.keys[6].key).unwrap();
    assert_eq!(account.owner, funded_fee_router::id());
    assert_eq!(account.data.len(), POLICY_BASE + RULES_LEN);
    let policy = funded_fee_router::MintAgencyPolicyV3::try_deserialize(&mut &account.data[..]).unwrap();
    assert_eq!(policy.mint, f.mint.pubkey());
    assert_eq!(policy.creator, f.creator.pubkey());
    assert_eq!(policy.authority, f.payer.pubkey());
    assert_eq!(policy.protocol_units, PROTOCOL_UNITS);
    assert_eq!(policy.directed_units, [5_000_000, 2_000_000, 1_000_000]);
    assert_eq!(policy.selected_agents, 6);
    assert_eq!(policy.config_revision, 1);
    assert_eq!(policy.promotion_recipient, f.payer.pubkey());
    assert_eq!(policy.settled_lamports, 0);
    assert_eq!(policy.paid_lamports, [0; 8]);
    assert_eq!(policy.withdrawn_lamports, [0; 8]);
    assert_eq!(read_rules(&account.data, POLICY_BASE).unwrap(), AgencyRules::default());
    assert_eq!(f.svm.get_balance(&f.keys[9].key).unwrap(), recipient_before + TRANSFER);
    assert_eq!(f.svm.get_balance(&f.creator.pubkey()).unwrap(),
        creator_before - router.lamports - account.lamports - TRANSFER);
}

#[test]
fn later_cpi_failure_rolls_back_policy_router_rent_and_an_earlier_fee_transfer() {
    let mut f = Fixture::new();
    let recipient_before = f.svm.get_account(&f.keys[9].key).unwrap();
    let creator_before = f.svm.get_account(&f.creator.pubkey()).unwrap();
    let config_before = f.svm.get_account(&f.keys[4].key).unwrap();
    assert!(f.svm.get_account(&f.keys[5].key).is_none());
    assert!(f.svm.get_account(&f.keys[6].key).is_none());
    let mut payload = f.payload.clone();
    assert_eq!(payload[43], 2);
    payload[43] = 3;
    // Third CPI is a valid, allowed System transfer, but cannot be funded.
    // The fixture's second CPI still transfers 20m first, proving its rollback.
    payload.extend_from_slice(&[7, 2, 0xc1, 0x49, 12, 12]);
    payload.extend_from_slice(&2u32.to_le_bytes());
    payload.extend_from_slice(&(CREATOR_BALANCE * 2).to_le_bytes());
    let plan = decode(&payload, &f.keys, &funded_fee_router::id()).unwrap();
    assert_eq!(plan.instructions.len(), 3);
    assert_eq!(plan.instructions[1].data[4..12], TRANSFER.to_le_bytes());
    let tx = f.transaction(payload);
    let failed = f.svm.send_transaction(tx).expect_err("later CPI must fail");
    let logs = failed.meta.logs.join("\n");
    assert!(logs.contains("ATOMIC_TEST_PUMP_CREATE_V2_ACCEPTED"), "{logs}");
    assert!(logs.contains("Transfer: insufficient lamports"), "failure must reach the last System CPI: {logs}");
    assert!(f.svm.get_account(&f.keys[5].key).is_none(), "router creation must roll back");
    assert!(f.svm.get_account(&f.keys[6].key).is_none(), "policy initialization must roll back");
    assert_eq!(f.svm.get_account(&f.keys[9].key).unwrap(), recipient_before);
    assert_eq!(f.svm.get_account(&f.creator.pubkey()).unwrap(), creator_before);
    assert_eq!(f.svm.get_account(&f.keys[4].key).unwrap(), config_before);
}
