//! Offline CPI boundary fixture only. This does not implement Pump create_v2,
//! mint creation, curve creation, buys, or any deployed Pump behavior.
use anchor_lang::solana_program::{
    account_info::AccountInfo, entrypoint, entrypoint::ProgramResult,
    msg, program_error::ProgramError, pubkey::Pubkey,
};
use anchor_lang::pubkey;

entrypoint!(process_instruction);

fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if *program_id != pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P")
        || accounts.len() != 3
        || !accounts[0].is_signer
        || !accounts[1].is_signer
        || !accounts[1].is_writable
        || data.len() != 59
        || data[..8] != [214, 144, 76, 236, 95, 139, 49, 180]
        || data[8..16] != *b"qa token"
        || data[16..48] != accounts[2].key.to_bytes()
        || data[48..] != *b"qa metadata"
    {
        return Err(ProgramError::InvalidInstructionData);
    }
    msg!("ATOMIC_TEST_PUMP_CREATE_V2_ACCEPTED");
    Ok(())
}
