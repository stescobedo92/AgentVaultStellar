#![no_std]
//! A wallet for AI agents that the agent cannot drain.
//!
//! The owner funds the vault and sets the rules. The agent can only call
//! `pay`, and the contract checks every payment against those rules.

mod error;
mod events;
mod state;
#[cfg(test)]
mod test;

use soroban_sdk::{contract, contractimpl, token::TokenClient, Address, Env, Map, String};

pub use error::Error;
use events::{AllowlistChanged, PauseChanged, Payment, RulesChanged};
use state::current_day;
pub use state::VaultState;

#[contract]
pub struct AgentVaultStellar;

#[contractimpl]
impl AgentVaultStellar {
    /// Sets the owner, the agent, the token and the initial rules. Works once.
    pub fn initialize(
        env: Env,
        owner: Address,
        agent: Address,
        token: Address,
        max_per_payment: i128,
        daily_budget: i128,
    ) -> Result<(), Error> {
        if VaultState::exists(&env) {
            return Err(Error::AlreadyInitialized);
        }
        owner.require_auth();
        if agent == owner {
            return Err(Error::InvalidAgent);
        }
        check_rules(max_per_payment, daily_budget)?;

        VaultState {
            owner,
            agent,
            token,
            max_per_payment,
            daily_budget,
            spent_today: 0,
            last_reset_day: current_day(&env),
            allowlist: Map::new(&env),
            paused: false,
        }
        .save(&env);
        Ok(())
    }

    /// Moves `amount` from `from` into the vault. Anyone can fund it.
    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<(), Error> {
        let state = VaultState::load(&env)?;
        from.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        TokenClient::new(&env, &state.token).transfer(
            &from,
            env.current_contract_address(),
            &amount,
        );
        Ok(())
    }

    /// Pays `amount` to `to`. Agent only, and only within the owner's rules.
    pub fn pay(env: Env, to: Address, amount: i128, memo: String) -> Result<(), Error> {
        let mut state = VaultState::load(&env)?;
        state.agent.require_auth();

        if state.paused {
            return Err(Error::Paused);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > state.max_per_payment {
            return Err(Error::ExceedsPerPayment);
        }
        if !state.is_allowlisted(&to) {
            return Err(Error::NotAllowlisted);
        }
        state.roll_over_day(&env);
        let spent_today = state
            .spent_today
            .checked_add(amount)
            .filter(|total| *total <= state.daily_budget)
            .ok_or(Error::ExceedsDailyBudget)?;

        state.spent_today = spent_today;
        state.save(&env);
        transfer_out(&env, &state, &to, amount)?;
        Payment {
            to,
            amount,
            memo,
            spent_today,
        }
        .publish(&env);
        Ok(())
    }

    /// Replaces both limits. What was already spent today still counts.
    pub fn set_rules(env: Env, max_per_payment: i128, daily_budget: i128) -> Result<(), Error> {
        let mut state = load_as_owner(&env)?;
        check_rules(max_per_payment, daily_budget)?;
        state.max_per_payment = max_per_payment;
        state.daily_budget = daily_budget;
        state.save(&env);
        RulesChanged {
            max_per_payment,
            daily_budget,
        }
        .publish(&env);
        Ok(())
    }

    pub fn add_to_allowlist(env: Env, address: Address) -> Result<(), Error> {
        let mut state = load_as_owner(&env)?;
        state.allowlist.set(address.clone(), true);
        state.save(&env);
        AllowlistChanged {
            address,
            allowed: true,
        }
        .publish(&env);
        Ok(())
    }

    pub fn remove_from_allowlist(env: Env, address: Address) -> Result<(), Error> {
        let mut state = load_as_owner(&env)?;
        state.allowlist.remove(address.clone());
        state.save(&env);
        AllowlistChanged {
            address,
            allowed: false,
        }
        .publish(&env);
        Ok(())
    }

    /// Kill switch: rejects every agent payment until `unpause`.
    pub fn pause(env: Env) -> Result<(), Error> {
        set_paused(&env, true)
    }

    pub fn unpause(env: Env) -> Result<(), Error> {
        set_paused(&env, false)
    }

    /// Sends `amount` back to the owner. Works while paused, so an owner can
    /// stop the agent first and then empty the vault.
    pub fn withdraw(env: Env, amount: i128) -> Result<(), Error> {
        let state = load_as_owner(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        transfer_out(&env, &state, &state.owner, amount)
    }

    /// The full vault state as of now: `spent_today` is already zero if the
    /// day changed since the last payment.
    pub fn get_state(env: Env) -> Result<VaultState, Error> {
        let mut state = VaultState::load(&env)?;
        state.roll_over_day(&env);
        Ok(state)
    }
}

fn load_as_owner(env: &Env) -> Result<VaultState, Error> {
    let state = VaultState::load(env)?;
    state.owner.require_auth();
    Ok(state)
}

fn check_rules(max_per_payment: i128, daily_budget: i128) -> Result<(), Error> {
    if max_per_payment <= 0 || daily_budget <= 0 {
        return Err(Error::InvalidRules);
    }
    Ok(())
}

fn set_paused(env: &Env, paused: bool) -> Result<(), Error> {
    let mut state = load_as_owner(env)?;
    state.paused = paused;
    state.save(env);
    PauseChanged { paused }.publish(env);
    Ok(())
}

/// Checks the balance first so that callers get a typed error instead of an
/// opaque token contract trap.
fn transfer_out(env: &Env, state: &VaultState, to: &Address, amount: i128) -> Result<(), Error> {
    let token = TokenClient::new(env, &state.token);
    let vault = env.current_contract_address();
    if amount > token.balance(&vault) {
        return Err(Error::InsufficientBalance);
    }
    token.transfer(&vault, to, &amount);
    Ok(())
}
