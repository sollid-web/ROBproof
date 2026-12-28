//! A SEP-40 price oracle for tests only. Its owner chooses how far from the ledger's clock the
//! price is dated, so `npm run attacks` can offer PolicyGuard a price from the future on Testnet.
//! No vault of the app uses it.
#![no_std]

use soroban_sdk::{Address, Env, Symbol, contract, contractimpl, contracttype, symbol_short};

const OWNER: Symbol = symbol_short!("OWNER");
const PRICE: Symbol = symbol_short!("PRICE");
const OFFSET: Symbol = symbol_short!("OFFSET");

#[contracttype]
pub enum Asset {
    Stellar(Address),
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
    pub fn __constructor(env: Env, owner: Address, price: i128) {
        env.storage().instance().set(&OWNER, &owner);
        env.storage().instance().set(&PRICE, &price);
        env.storage().instance().set(&OFFSET, &0i64);
    }

    /// Date the price `offset_s` seconds after the ledger's clock, or before it if negative.
    pub fn set_offset(env: Env, offset_s: i64) {
        let owner: Address = env.storage().instance().get(&OWNER).unwrap();
        owner.require_auth();
        env.storage().instance().set(&OFFSET, &offset_s);
    }

    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        let offset: i64 = env.storage().instance().get(&OFFSET).unwrap();
        Some(PriceData {
            price: env.storage().instance().get(&PRICE).unwrap(),
            timestamp: env.ledger().timestamp().saturating_add_signed(offset),
        })
    }

    pub fn decimals(_env: Env) -> u32 {
        14
    }
}
