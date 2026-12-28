//! A price oracle that says whatever it is told. For tests on Testnet only.
//!
//! Reflector can't be asked to publish an old price, or one dated in the future. `npm run prove`
//! gives a test vault this oracle instead, and checks that PolicyGuard refuses both.
#![no_std]

use soroban_sdk::{Env, Symbol, contract, contractimpl, contracttype, symbol_short};

const PRICE: Symbol = symbol_short!("PRICE");
/// The same as Reflector's.
const DECIMALS: u32 = 14;

/// The parts of SEP-40 that PolicyGuard calls.
#[contracttype]
pub enum Asset {
    Stellar(soroban_sdk::Address),
    Other(Symbol),
}

#[contracttype]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contract]
pub struct TestOracle;

#[contractimpl]
impl TestOracle {
    pub fn set(env: Env, price: i128, timestamp: u64) {
        env.storage()
            .instance()
            .set(&PRICE, &PriceData { price, timestamp });
    }

    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        env.storage().instance().get(&PRICE)
    }

    pub fn decimals(_env: Env) -> u32 {
        DECIMALS
    }
}
