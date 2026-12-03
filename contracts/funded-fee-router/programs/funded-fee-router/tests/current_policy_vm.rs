//! Offline replay of the captured Devnet revision-4 purchase and burn.
//! Ported from the pinned program review at deb396fb. Set FUNDED_CURRENT_POLICY_FIXTURE
//! to the public snapshot JSON and FUNDED_ROUTER_TEST_SO to the reviewed candidate ELF.
//! Set FUNDED_DEVNET_PROGRAM_ID to the snapshot's programId before compiling.
//! Run with the Devnet and configurable RICH features and pass `--ignored` to Cargo's test harness.
//! Signature and blockhash checks are disabled only in this in-process VM.

#![cfg(all(feature = "devnet-v3-program", feature = "configurable-rich-assets"))]

use anchor_lang::{
    prelude::Pubkey,
    solana_program::instruction::{AccountMeta, Instruction},
    AccountDeserialize,
};
use funded_fee_router::MintAgencyPolicyV3;
use litesvm::LiteSVM;
use serde_json::Value;
use solana_message_lite::{v0, AddressLookupTableAccount, Message, VersionedMessage};
use solana_transaction_lite::versioned::VersionedTransaction;
use std::{path::PathBuf, str::FromStr};

fn pubkey(value: &str) -> Pubkey {
    Pubkey::from_str(value).unwrap()
}

fn decode_hex(value: &str) -> Vec<u8> {
    assert_eq!(value.len() % 2, 0, "fixture hex must contain whole bytes");
    value
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn amount(data: &[u8], offset: usize) -> u64 {
    u64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}

#[test]
#[ignore = "requires FUNDED_CURRENT_POLICY_FIXTURE and FUNDED_ROUTER_TEST_SO with public Devnet replay inputs"]
fn actual_current_policy_purchase_burn_and_replay() {
    let path = PathBuf::from(
        std::env::var_os("FUNDED_CURRENT_POLICY_FIXTURE")
            .expect("path to the public Devnet snapshot"),
    );
    let fixture: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let directory = path.parent().unwrap();
    let key = |field: &str| pubkey(fixture[field].as_str().unwrap());
    let program = key("programId");
    assert_eq!(program, funded_fee_router::id());

    let mut svm = LiteSVM::new()
        .with_sigverify(false)
        .with_blockhash_check(false)
        .with_transaction_history(0);
    for account in fixture["accounts"].as_array().unwrap() {
        if account["executable"].as_bool().unwrap() {
            continue;
        }
        svm.set_account(
            pubkey(account["address"].as_str().unwrap()),
            solana_account::Account {
                lamports: account["lamports"].as_u64().unwrap(),
                data: decode_hex(account["dataHex"].as_str().unwrap()),
                owner: pubkey(account["owner"].as_str().unwrap()),
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
    }
    let external_programs = fixture["programs"].as_array().unwrap();
    assert!(
        !external_programs.is_empty(),
        "fixture must include real DEX programs"
    );
    for external in external_programs {
        let bytes = std::fs::read(directory.join(external["file"].as_str().unwrap())).unwrap();
        let hash = solana_sha256_hasher::hashv(&[&bytes]);
        let hash = hash
            .to_bytes()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        assert_eq!(hash, external["sha256"].as_str().unwrap());
        svm.add_program(pubkey(external["address"].as_str().unwrap()), &bytes)
            .unwrap();
    }
    let candidate = std::fs::read(
        std::env::var_os("FUNDED_ROUTER_TEST_SO").expect("path to the candidate ELF"),
    )
    .unwrap();
    svm.add_program(program, &candidate).unwrap();

    let instructions = fixture["instructions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|instruction| Instruction {
            program_id: pubkey(instruction["programId"].as_str().unwrap()),
            data: decode_hex(instruction["dataHex"].as_str().unwrap()),
            accounts: instruction["keys"]
                .as_array()
                .unwrap()
                .iter()
                .map(|account| AccountMeta {
                    pubkey: pubkey(account["pubkey"].as_str().unwrap()),
                    is_signer: account["isSigner"].as_bool().unwrap(),
                    is_writable: account["isWritable"].as_bool().unwrap(),
                })
                .collect(),
        })
        .collect::<Vec<_>>();
    let payer = key("authority");
    let signer = key("priceSigner");
    let blockhash = svm.latest_blockhash();
    let base_message = Message::new_with_blockhash(&instructions, Some(&payer), &blockhash);
    let addresses = base_message
        .account_keys
        .into_iter()
        .filter(|key| *key != payer && *key != signer)
        .collect::<Vec<_>>();

    // The local lookup table keeps the captured instructions within the network packet limit.
    let lookup_table = Pubkey::new_unique();
    let mut table = vec![0; 56];
    table[..4].copy_from_slice(&1u32.to_le_bytes());
    table[4..12].copy_from_slice(&u64::MAX.to_le_bytes());
    for address in &addresses {
        table.extend_from_slice(address.as_ref());
    }
    svm.set_account(
        lookup_table,
        solana_account::Account {
            lamports: 10_000_000,
            data: table,
            owner: pubkey("AddressLookupTab1e1111111111111111111111111"),
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
    let message = VersionedMessage::V0(
        v0::Message::try_compile(
            &payer,
            &instructions,
            &[AddressLookupTableAccount {
                key: lookup_table,
                addresses,
            }],
            blockhash,
        )
        .unwrap(),
    );
    let transaction = VersionedTransaction {
        signatures: vec![Default::default(); message.header().num_required_signatures as usize],
        message,
    };
    let wire_size = 1 + 64 * transaction.signatures.len() + transaction.message.serialize().len();
    assert!(
        wire_size <= 1232,
        "transaction exceeds packet limit: {wire_size}"
    );

    let vault = key("vault");
    let mint = key("boughtMint");
    let ata = key("ata");
    let policy = key("policy");
    let receipt = key("receipt");
    let vault_before = svm.get_account(&vault).unwrap().lamports;
    let supply_before = amount(&svm.get_account(&mint).unwrap().data, 36);
    let ata_before = svm
        .get_account(&ata)
        .filter(|account| account.data.len() >= 72)
        .map_or(0, |account| amount(&account.data, 64));
    let before =
        MintAgencyPolicyV3::try_deserialize(&mut svm.get_account(&policy).unwrap().data.as_slice())
            .unwrap();

    let result = svm
        .send_transaction(transaction.clone())
        .unwrap_or_else(|error| {
            let logs = error.meta.logs.iter().rev().take(10).collect::<Vec<_>>();
            panic!(
                "captured purchase failed: {:?}; recent logs: {logs:?}",
                error.err
            )
        });
    let spent = vault_before - svm.get_account(&vault).unwrap().lamports;
    let burned = supply_before - amount(&svm.get_account(&mint).unwrap().data, 36);
    assert!(spent > 0 && spent <= fixture["quote"].as_str().unwrap().parse::<u64>().unwrap());
    assert!(burned >= fixture["minimum"].as_str().unwrap().parse::<u64>().unwrap());
    assert_eq!(amount(&svm.get_account(&ata).unwrap().data, 64), ata_before);
    assert!(svm.get_account(&payer).unwrap().lamports >= 3_000_000_000);

    let saved = svm.get_account(&receipt).unwrap();
    assert_eq!(saved.owner, program);
    assert_eq!(saved.data.len(), 209);
    assert_eq!(amount(&saved.data, 136), spent);
    assert_eq!(amount(&saved.data, 144), burned);

    let final_policy = svm.get_account(&policy).unwrap();
    let after = MintAgencyPolicyV3::try_deserialize(&mut final_policy.data.as_slice()).unwrap();
    let category = fixture["category"].as_u64().unwrap() as usize;
    assert!(category < before.withdrawn_lamports.len());
    assert_eq!(after.config_revision, before.config_revision);
    assert_eq!(after.config_revision, 4);
    assert_eq!(after.protocol_units, before.protocol_units);
    assert_eq!(after.paid_lamports, before.paid_lamports);
    assert_eq!(after.settled_lamports, before.settled_lamports);
    for (index, previous) in before.withdrawn_lamports.iter().enumerate() {
        let increment = if index == category { spent } else { 0 };
        assert_eq!(after.withdrawn_lamports[index], previous + increment);
    }
    if category == 7 {
        let agent = fixture["agent"].as_u64().unwrap() as usize;
        assert_eq!(after.agent_spent[agent], before.agent_spent[agent] + spent);
        assert_eq!(
            after.completed_agents,
            before.completed_agents | (1 << agent)
        );
    }

    let final_vault = svm.get_account(&vault).unwrap();
    let duplicate = svm
        .send_transaction(transaction)
        .expect_err("receipt replay must fail with VM transaction history disabled");
    assert!(!format!("{duplicate:?}").contains("AlreadyProcessed"));
    assert_eq!(svm.get_account(&policy).unwrap(), final_policy);
    assert_eq!(svm.get_account(&vault).unwrap(), final_vault);
    println!(
        "ACTUAL_CURRENT_POLICY_VM category={category} revision={} asset_revision={} spent={spent} burned={burned} compute_units={} replay_rejected=true source_slot={}",
        after.config_revision, fixture["assetRevision"], result.compute_units_consumed, fixture["slot"],
    );
}
