use anchor_lang::prelude::*;
use anchor_lang::solana_program::{instruction::{AccountMeta, Instruction}, program::invoke};
use crate::error::ErrorCode;
use super::agency_policy_v3::{self, InitializeAgencyMintV3};

const MAX_DATA: usize = 2048;
const PUMP: Pubkey = pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
const TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const MEMO: Pubkey = pubkey!("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const LEGACY_LOCK: Pubkey = pubkey!("EPywNBhXu8QEeukKfwKwo7WPBw6KoSbUGyKgcMFPH9pT");
const CREATE: [u8; 8] = [214,144,76,236,95,139,49,180];
const BUYS: [[u8; 8]; 6] = [[102,6,61,18,1,218,235,234], [194,171,28,70,104,77,91,47],
    [225,247,80,30,213,179,132,136], [56,252,116,8,158,223,205,95],
    [184,23,238,97,103,197,211,61], [7,5,29,196,245,23,101,80]];
const LOCKS: [[u8; 8]; 2] = [[121,151,206,91,80,63,248,57], [84,47,157,203,105,240,182,192]];

#[derive(Clone)]
pub struct KeyMeta { pub key: Pubkey, pub signer: bool, pub writable: bool }
pub struct AtomicPlan {
    pub directed_units: [u32; 3], pub selected_agents: u8, pub config_revision: u64,
    pub intent_hash: [u8; 32], pub instructions: Vec<Instruction>,
}
struct Reader<'a> { data: &'a [u8], at: usize }
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let end = self.at.checked_add(n).ok_or(ErrorCode::InvalidAtomicLaunchV1)?;
        require!(end <= self.data.len(), ErrorCode::InvalidAtomicLaunchV1);
        let bytes = &self.data[self.at..end]; self.at = end; Ok(bytes)
    }
    fn byte(&mut self) -> Result<u8> { Ok(self.take(1)?[0]) }
    fn varint(&mut self) -> Result<u64> {
        let mut n = 0u64;
        for i in 0..10 {
            let b = self.byte()?;
            require!(i != 9 || b <= 1, ErrorCode::InvalidAtomicLaunchV1);
            n |= u64::from(b & 127) << (i * 7);
            if b & 128 == 0 {
                require!(i == 0 || b != 0, ErrorCode::InvalidAtomicLaunchV1);
                return Ok(n);
            }
        }
        err!(ErrorCode::InvalidAtomicLaunchV1)
    }
}
fn allowed(ix: &Instruction, index: usize, own: &Pubkey) -> bool {
    let data = &ix.data;
    if index == 0 { return ix.program_id == PUMP && data.starts_with(&CREATE); }
    if ix.program_id == PUMP { return BUYS.iter().any(|disc| data.starts_with(disc)); }
    if ix.program_id == Pubkey::default() { return data.len() == 12 && data.starts_with(&2u32.to_le_bytes()); }
    if ix.program_id == ATA { return data.is_empty() || data.as_slice() == [1]; }
    if ix.program_id == TOKEN || ix.program_id == TOKEN_2022 { return data.len() == 10 && [12,15].contains(&data[0]); }
    if ix.program_id == *own || ix.program_id == LEGACY_LOCK {
        return [16,20,24,28].contains(&data.len()) && LOCKS.iter().any(|disc| data.starts_with(disc));
    }
    ix.program_id == MEMO && data.len() <= 256
}

/// Bounded, deterministic decoding. Account flags cannot exceed transaction
/// privileges; CPI never receives a newly signed PDA or extra authority.
pub fn decode(payload: &[u8], keys: &[KeyMeta], own: &Pubkey) -> Result<AtomicPlan> {
    require!(payload.len() <= MAX_DATA && (8..=64).contains(&keys.len()), ErrorCode::InvalidAtomicLaunchV1);
    for (i, item) in keys.iter().enumerate() {
        require!(!keys[..i].iter().any(|prior| prior.key == item.key), ErrorCode::InvalidAtomicLaunchV1);
        require!(!item.signer || i == 1 || i == 2, ErrorCode::InvalidAtomicLaunchV1);
    }
    require!(keys[1].signer && keys[1].writable && keys[2].signer && keys[5].writable
        && keys[6].writable && keys[7].key == Pubkey::default(), ErrorCode::InvalidAtomicLaunchV1);
    let mut reader = Reader { data: payload, at: 0 };
    let mut units = [0u32; 3];
    for value in &mut units { let b = reader.take(3)?; *value = u32::from_le_bytes([b[0], b[1], b[2], 0]); }
    let selected = reader.byte()?; let revision = reader.varint()?;
    let mut intent_hash = [0u8; 32]; intent_hash.copy_from_slice(reader.take(32)?);
    let count = reader.byte()?;
    require!(units.iter().all(|n| *n <= 8_000_000) && units.iter().sum::<u32>() == 8_000_000
        && selected <= 7 && revision > 0 && (1..=20).contains(&count), ErrorCode::InvalidAtomicLaunchV1);
    let mut instructions = Vec::with_capacity(usize::from(count));
    for index in 0..count {
        let program_index = usize::from(reader.byte()?); let length = reader.byte()?;
        require!(program_index < keys.len() && length <= 64, ErrorCode::InvalidAtomicLaunchV1);
        let mut accounts = Vec::with_capacity(usize::from(length));
        for _ in 0..length {
            let tag = reader.byte()?; let i = usize::from(tag & 63);
            require!(i < keys.len(), ErrorCode::InvalidAtomicLaunchV1);
            let signer = tag & 128 != 0; let writable = tag & 64 != 0;
            require!((!signer || keys[i].signer) && (!writable || keys[i].writable), ErrorCode::InvalidAtomicLaunchV1);
            accounts.push(AccountMeta { pubkey: keys[i].key, is_signer: signer, is_writable: writable });
        }
        let size = reader.varint()?;
        require!(size <= MAX_DATA as u64, ErrorCode::InvalidAtomicLaunchV1);
        let mut data = Vec::with_capacity(size as usize);
        while data.len() < size as usize {
            let tag = reader.byte()?;
            if (128..192).contains(&tag) {
                let i = usize::from(tag - 128); require!(i < keys.len(), ErrorCode::InvalidAtomicLaunchV1);
                data.extend_from_slice(keys[i].key.as_ref());
            } else {
                require!((1..128).contains(&tag), ErrorCode::InvalidAtomicLaunchV1);
                data.extend_from_slice(reader.take(usize::from(tag))?);
            }
            require!(data.len() <= size as usize, ErrorCode::InvalidAtomicLaunchV1);
        }
        let ix = Instruction { program_id: keys[program_index].key, accounts, data };
        require!(allowed(&ix, usize::from(index), own), ErrorCode::InvalidAtomicLaunchV1);
        instructions.push(ix);
    }
    require!(reader.at == payload.len(), ErrorCode::InvalidAtomicLaunchV1);
    Ok(AtomicPlan { directed_units: units, selected_agents: selected, config_revision: revision, intent_hash, instructions })
}

#[event]
pub struct AtomicLaunchAuthorizedV1 { pub mint: Pubkey, pub creator: Pubkey, pub intent_hash: [u8; 32] }

pub fn handler<'info>(ctx: Context<'info, InitializeAgencyMintV3<'info>>, payload: Vec<u8>) -> Result<()> {
    let mint = ctx.accounts.mint.key(); let creator = ctx.accounts.creator.key();
    let mut infos = ctx.accounts.to_account_infos(); infos.extend_from_slice(ctx.remaining_accounts);
    let keys: Vec<KeyMeta> = infos.iter().map(|a| KeyMeta { key: *a.key, signer: a.is_signer, writable: a.is_writable }).collect();
    let plan = decode(&payload, &keys, ctx.program_id)?;
    require!([mint, creator].iter().all(|k| plan.instructions[0].accounts.iter().any(|m| m.pubkey == *k && m.is_signer)), ErrorCode::InvalidAtomicLaunchV1);
    agency_policy_v3::initialize_mint(ctx, plan.directed_units, plan.selected_agents, plan.config_revision)?;
    for ix in &plan.instructions {
        let mut selected = Vec::with_capacity(ix.accounts.len() + 1);
        for meta in &ix.accounts {
            selected.push(infos.iter().find(|a| *a.key == meta.pubkey).ok_or(ErrorCode::InvalidAtomicLaunchV1)?.clone());
        }
        let program = infos.iter().find(|a| *a.key == ix.program_id).ok_or(ErrorCode::InvalidAtomicLaunchV1)?;
        require!(program.executable, ErrorCode::InvalidAtomicLaunchV1);
        selected.push(program.clone());
        invoke(ix, &selected)?;
    }
    emit!(AtomicLaunchAuthorizedV1 { mint, creator, intent_hash: plan.intent_hash });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;
    fn fixture() -> (Vec<u8>, Vec<KeyMeta>, Pubkey) {
        let j: serde_json::Value = serde_json::from_str(include_str!(concat!(env!("CARGO_MANIFEST_DIR"),
            "/../../../../tests/fixtures/atomic-launch-codec-v1.json"))).unwrap();
        let raw = j["payload"].as_str().unwrap();
        let payload = (0..raw.len()).step_by(2).map(|i| u8::from_str_radix(&raw[i..i+2],16).unwrap()).collect();
        let keys = j["keys"].as_array().unwrap().iter().map(|row| KeyMeta {
            key: Pubkey::from_str(row["pubkey"].as_str().unwrap()).unwrap(),
            signer: row["isSigner"].as_bool().unwrap(), writable: row["isWritable"].as_bool().unwrap(),
        }).collect();
        (payload,keys,Pubkey::from_str(j["programId"].as_str().unwrap()).unwrap())
    }
    #[test]
    fn javascript_payload_decodes_exact_policy_and_cpi_data() {
        let (payload,keys,own) = fixture(); let plan = decode(&payload,&keys,&own).unwrap();
        assert_eq!(plan.directed_units,[5_000_000,2_000_000,1_000_000]);
        assert_eq!(plan.config_revision,4); assert_eq!(plan.intent_hash,[170u8;32]);
        assert_eq!(plan.instructions.len(),2); assert_eq!(plan.instructions[0].program_id,PUMP);
        assert_eq!(plan.instructions[0].data[16..48],keys[5].key.to_bytes());
        assert_eq!(plan.instructions[1].data[4..12],20_000_000u64.to_le_bytes());
    }
    #[test]
    fn malformed_and_trailing_payloads_fail_closed() {
        let (payload,keys,own) = fixture();
        for n in 0..payload.len() { assert!(decode(&payload[..n],&keys,&own).is_err()); }
        let mut extra = payload.clone(); extra.push(0); assert!(decode(&extra,&keys,&own).is_err());
        let mut overflow = payload.clone(); overflow[10..20].fill(255); assert!(decode(&overflow,&keys,&own).is_err());
    }
    #[test]
    fn cpi_cannot_gain_a_signer_or_writable_privilege() {
        let (payload,mut keys,own) = fixture();
        keys[5].signer=true; assert!(decode(&payload,&keys,&own).is_err()); keys[5].signer=false;
        keys[2].writable=false; assert!(decode(&payload,&keys,&own).is_err());
    }
    #[test]
    fn unknown_program_and_repeated_accounts_are_rejected() {
        let (payload,mut keys,own) = fixture();
        let i=keys.iter().position(|x|x.key==PUMP).unwrap();keys[i].key=Pubkey::new_unique();
        assert!(decode(&payload,&keys,&own).is_err());
        let (_,mut keys,_) = fixture();keys[3].key=keys[1].key;
        assert!(decode(&payload,&keys,&own).is_err());
    }
}
