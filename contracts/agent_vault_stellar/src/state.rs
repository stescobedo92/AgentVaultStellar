use soroban_sdk::{contracttype, symbol_short, Address, Env, Map, Symbol};

use crate::error::Error;

const VAULT: Symbol = symbol_short!("VAULT");
const SECONDS_PER_DAY: u64 = 86_400;

/// Every write renews the vault for 30 days once less than 7 remain, assuming
/// 5-second ledgers.
const TTL_THRESHOLD: u32 = 120_960;
pub const TTL_EXTEND_TO: u32 = 518_400;

/// The whole vault, stored as a single instance entry and returned as is by
/// `get_state`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultState {
    pub owner: Address,
    pub agent: Address,
    pub token: Address,
    pub max_per_payment: i128,
    pub daily_budget: i128,
    pub spent_today: i128,
    pub last_reset_day: u64,
    pub allowlist: Map<Address, bool>,
    pub paused: bool,
}

impl VaultState {
    pub fn exists(env: &Env) -> bool {
        env.storage().instance().has(&VAULT)
    }

    pub fn load(env: &Env) -> Result<Self, Error> {
        env.storage()
            .instance()
            .get(&VAULT)
            .ok_or(Error::NotInitialized)
    }

    pub fn save(&self, env: &Env) {
        let storage = env.storage().instance();
        storage.set(&VAULT, self);
        storage.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Clears `spent_today` if the UTC day changed since the last reset.
    pub fn roll_over_day(&mut self, env: &Env) {
        let today = current_day(env);
        if today != self.last_reset_day {
            self.spent_today = 0;
            self.last_reset_day = today;
        }
    }

    pub fn is_allowlisted(&self, address: &Address) -> bool {
        self.allowlist.get(address.clone()).unwrap_or(false)
    }
}

/// Days since the Unix epoch, in UTC, according to the ledger clock.
pub fn current_day(env: &Env) -> u64 {
    env.ledger().timestamp() / SECONDS_PER_DAY
}
