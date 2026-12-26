#![cfg(test)]

use soroban_sdk::{
    testutils::{
        storage::Instance as _, Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    Address, Env, Event, IntoVal, InvokeError, String, Val, Vec,
};

use crate::{
    events::{AllowlistChanged, PauseChanged, Payment, RulesChanged},
    AgentVaultStellar, AgentVaultStellarClient, Error, VaultState,
};

const XLM: i128 = 10_000_000;
const CAP: i128 = 10 * XLM;
const BUDGET: i128 = 25 * XLM;
const FUNDING: i128 = 1_000 * XLM;
const DAY: u64 = 86_400;
const TODAY: u64 = 20_000;

struct Fixture {
    env: Env,
    vault: AgentVaultStellarClient<'static>,
    token: TokenClient<'static>,
    owner: Address,
    agent: Address,
    shop: Address,
    attacker: Address,
}

impl Fixture {
    /// A deployed but not yet initialized vault. The owner holds the funds.
    fn uninitialized() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(TODAY * DAY);
        let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let owner = Address::generate(&env);
        StellarAssetClient::new(&env, &asset.address()).mint(&owner, &(2 * FUNDING));
        Self {
            vault: AgentVaultStellarClient::new(&env, &env.register(AgentVaultStellar, ())),
            token: TokenClient::new(&env, &asset.address()),
            agent: Address::generate(&env),
            shop: Address::generate(&env),
            attacker: Address::generate(&env),
            owner,
            env,
        }
    }

    /// The demo configuration: 10 XLM cap, 25 XLM per day, 1000 XLM funded,
    /// `shop` allowlisted.
    fn new() -> Self {
        let f = Self::uninitialized();
        f.vault
            .initialize(&f.owner, &f.agent, &f.token.address, &CAP, &BUDGET);
        f.vault.deposit(&f.owner, &FUNDING);
        f.vault.add_to_allowlist(&f.shop);
        f
    }

    fn memo(&self) -> String {
        String::from_str(&self.env, "api call")
    }

    fn pay(&self, amount: i128) {
        self.vault.pay(&self.shop, &amount, &self.memo());
    }

    fn vault_balance(&self) -> i128 {
        self.token.balance(&self.vault.address)
    }

    /// What is physically in storage, without the day rollover of `get_state`.
    fn stored(&self) -> VaultState {
        self.env
            .as_contract(&self.vault.address, || VaultState::load(&self.env))
            .unwrap()
    }

    /// The payment must fail with `expected`, move nothing and change nothing.
    fn assert_pay_rejected(&self, to: &Address, amount: i128, expected: Error) {
        let state = self.stored();
        let balances = (self.vault_balance(), self.token.balance(to));
        assert_eq!(
            self.vault.try_pay(to, &amount, &self.memo()),
            Err(Ok(expected))
        );
        assert_eq!(self.stored(), state);
        assert_eq!((self.vault_balance(), self.token.balance(to)), balances);
    }

    /// Only `signer` signs, and only this exact call.
    fn sign_as(&self, signer: &Address, fn_name: &str, args: Vec<Val>) {
        self.env.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract: &self.vault.address,
                fn_name,
                args,
                sub_invokes: &[],
            },
        }]);
    }
}

// --- initialize -----------------------------------------------------------

#[test]
fn initialize_stores_the_rules_and_starts_clean() {
    let f = Fixture::uninitialized();
    f.vault
        .initialize(&f.owner, &f.agent, &f.token.address, &CAP, &BUDGET);

    let state = f.vault.get_state();
    assert_eq!(state.owner, f.owner);
    assert_eq!(state.agent, f.agent);
    assert_eq!(state.token, f.token.address);
    assert_eq!(state.max_per_payment, CAP);
    assert_eq!(state.daily_budget, BUDGET);
    assert_eq!(state.spent_today, 0);
    assert_eq!(state.last_reset_day, TODAY);
    assert!(state.allowlist.is_empty());
    assert!(!state.paused);
}

#[test]
fn initialize_cannot_be_called_twice() {
    let f = Fixture::new();
    let before = f.stored();
    assert_eq!(
        f.vault
            .try_initialize(&f.attacker, &f.agent, &f.token.address, &CAP, &BUDGET),
        Err(Ok(Error::AlreadyInitialized))
    );
    assert_eq!(f.stored(), before);
}

#[test]
fn initialize_rejects_non_positive_rules() {
    let f = Fixture::uninitialized();
    for (cap, budget) in [(0, BUDGET), (-1, BUDGET), (CAP, 0), (CAP, -1)] {
        assert_eq!(
            f.vault
                .try_initialize(&f.owner, &f.agent, &f.token.address, &cap, &budget),
            Err(Ok(Error::InvalidRules))
        );
    }
}

#[test]
fn initialize_rejects_an_agent_that_is_also_the_owner() {
    let f = Fixture::uninitialized();
    assert_eq!(
        f.vault
            .try_initialize(&f.owner, &f.owner, &f.token.address, &CAP, &BUDGET),
        Err(Ok(Error::InvalidAgent))
    );
}

#[test]
fn initialize_requires_the_owner_signature() {
    let f = Fixture::uninitialized();
    let args = (&f.owner, &f.agent, &f.token.address, CAP, BUDGET);
    f.sign_as(&f.attacker, "initialize", args.into_val(&f.env));
    assert_eq!(
        f.vault
            .try_initialize(&f.owner, &f.agent, &f.token.address, &CAP, &BUDGET),
        Err(Err(InvokeError::Abort))
    );
}

#[test]
fn every_function_fails_before_initialize() {
    let f = Fixture::uninitialized();
    let expected = Err(Ok(Error::NotInitialized));
    assert_eq!(f.vault.try_deposit(&f.owner, &XLM), expected);
    assert_eq!(f.vault.try_pay(&f.shop, &XLM, &f.memo()), expected);
    assert_eq!(f.vault.try_set_rules(&CAP, &BUDGET), expected);
    assert_eq!(f.vault.try_add_to_allowlist(&f.shop), expected);
    assert_eq!(f.vault.try_remove_from_allowlist(&f.shop), expected);
    assert_eq!(f.vault.try_pause(), expected);
    assert_eq!(f.vault.try_unpause(), expected);
    assert_eq!(f.vault.try_withdraw(&XLM), expected);
    assert_eq!(
        f.vault.try_get_state().map(|_| ()),
        Err(Ok(Error::NotInitialized))
    );
}

// --- deposit --------------------------------------------------------------

#[test]
fn deposit_moves_funds_into_the_vault() {
    let f = Fixture::new();
    f.vault.deposit(&f.owner, &XLM);
    assert_eq!(f.vault_balance(), FUNDING + XLM);
    assert_eq!(f.token.balance(&f.owner), FUNDING - XLM);
}

#[test]
fn deposit_rejects_non_positive_amounts() {
    let f = Fixture::new();
    for amount in [0, -1] {
        assert_eq!(
            f.vault.try_deposit(&f.owner, &amount),
            Err(Ok(Error::InvalidAmount))
        );
    }
    assert_eq!(f.vault_balance(), FUNDING);
}

#[test]
fn deposit_requires_the_depositor_signature() {
    let f = Fixture::new();
    f.sign_as(&f.attacker, "deposit", (&f.owner, XLM).into_val(&f.env));
    assert_eq!(
        f.vault.try_deposit(&f.owner, &XLM),
        Err(Err(InvokeError::Abort))
    );
    assert_eq!(f.vault_balance(), FUNDING);
}

// --- pay: accepted --------------------------------------------------------

#[test]
fn pay_moves_funds_and_records_the_spend() {
    let f = Fixture::new();
    f.pay(5 * XLM);
    assert_eq!(f.token.balance(&f.shop), 5 * XLM);
    assert_eq!(f.vault_balance(), FUNDING - 5 * XLM);
    assert_eq!(f.vault.get_state().spent_today, 5 * XLM);
}

#[test]
fn pay_emits_a_payment_event() {
    let f = Fixture::new();
    f.pay(5 * XLM);
    let events = f.env.events().all().filter_by_contract(&f.vault.address);
    assert_eq!(
        events,
        [Payment {
            to: f.shop.clone(),
            amount: 5 * XLM,
            memo: f.memo(),
            spent_today: 5 * XLM,
        }
        .to_xdr(&f.env, &f.vault.address)]
    );
}

#[test]
fn pay_accepts_exactly_the_cap_and_exactly_the_budget() {
    let f = Fixture::new();
    f.pay(CAP);
    f.pay(CAP);
    f.pay(BUDGET - 2 * CAP);
    assert_eq!(f.vault.get_state().spent_today, BUDGET);
    assert_eq!(f.token.balance(&f.shop), BUDGET);
}

// --- pay: rejected --------------------------------------------------------

#[test]
fn pay_rejects_everything_while_paused() {
    let f = Fixture::new();
    f.vault.pause();
    f.assert_pay_rejected(&f.shop, XLM, Error::Paused);
    f.vault.unpause();
    f.pay(XLM);
    assert_eq!(f.token.balance(&f.shop), XLM);
}

#[test]
fn pay_rejects_non_positive_amounts() {
    let f = Fixture::new();
    f.assert_pay_rejected(&f.shop, 0, Error::InvalidAmount);
    f.assert_pay_rejected(&f.shop, -XLM, Error::InvalidAmount);
    f.assert_pay_rejected(&f.shop, i128::MIN, Error::InvalidAmount);
}

#[test]
fn pay_rejects_one_stroop_above_the_cap() {
    let f = Fixture::new();
    f.assert_pay_rejected(&f.shop, CAP + 1, Error::ExceedsPerPayment);
    f.assert_pay_rejected(&f.shop, 500 * XLM, Error::ExceedsPerPayment);
}

#[test]
fn pay_rejects_unknown_and_removed_destinations() {
    let f = Fixture::new();
    f.assert_pay_rejected(&f.attacker, XLM, Error::NotAllowlisted);
    f.vault.remove_from_allowlist(&f.shop);
    f.assert_pay_rejected(&f.shop, XLM, Error::NotAllowlisted);
}

#[test]
fn pay_rejects_one_stroop_above_the_daily_budget() {
    let f = Fixture::new();
    f.pay(CAP);
    f.pay(CAP);
    f.assert_pay_rejected(&f.shop, BUDGET - 2 * CAP + 1, Error::ExceedsDailyBudget);
}

#[test]
fn pay_rejects_a_spend_that_would_overflow() {
    let f = Fixture::new();
    f.pay(XLM);
    f.vault.set_rules(&i128::MAX, &i128::MAX);
    f.assert_pay_rejected(&f.shop, i128::MAX, Error::ExceedsDailyBudget);
}

#[test]
fn pay_rejects_more_than_the_vault_holds() {
    let f = Fixture::new();
    f.vault.withdraw(&(FUNDING - XLM));
    f.assert_pay_rejected(&f.shop, 2 * XLM, Error::InsufficientBalance);
}

#[test]
fn pay_checks_the_rules_in_the_documented_order() {
    let f = Fixture::new();
    f.pay(CAP);
    f.pay(CAP);
    // 6 XLM is under the cap but over the 5 XLM left in the budget.
    let over_budget = 6 * XLM;

    f.vault.pause();
    f.assert_pay_rejected(&f.attacker, -1, Error::Paused);
    f.assert_pay_rejected(&f.attacker, CAP + 1, Error::Paused);
    f.vault.unpause();
    f.assert_pay_rejected(&f.attacker, -1, Error::InvalidAmount);
    f.assert_pay_rejected(&f.attacker, CAP + 1, Error::ExceedsPerPayment);
    f.assert_pay_rejected(&f.attacker, over_budget, Error::NotAllowlisted);
    f.assert_pay_rejected(&f.shop, over_budget, Error::ExceedsDailyBudget);
}

// --- daily budget rollover ------------------------------------------------

#[test]
fn budget_resets_at_midnight_utc_and_not_a_second_before() {
    let f = Fixture::new();
    f.pay(CAP);
    f.pay(CAP);
    f.pay(BUDGET - 2 * CAP);

    f.env.ledger().set_timestamp((TODAY + 1) * DAY - 1);
    f.assert_pay_rejected(&f.shop, 1, Error::ExceedsDailyBudget);

    f.env.ledger().set_timestamp((TODAY + 1) * DAY);
    f.pay(CAP);
    let state = f.vault.get_state();
    assert_eq!(state.spent_today, CAP);
    assert_eq!(state.last_reset_day, TODAY + 1);
}

#[test]
fn get_state_shows_the_new_day_before_any_payment_happens() {
    let f = Fixture::new();
    f.pay(CAP);
    f.env.ledger().set_timestamp((TODAY + 3) * DAY);
    let state = f.vault.get_state();
    assert_eq!(state.spent_today, 0);
    assert_eq!(state.last_reset_day, TODAY + 3);
}

#[test]
fn a_rejected_payment_does_not_persist_the_day_reset() {
    let f = Fixture::new();
    f.pay(CAP);
    f.vault.set_rules(&CAP, &XLM);
    f.env.ledger().set_timestamp((TODAY + 1) * DAY);
    f.assert_pay_rejected(&f.shop, 2 * XLM, Error::ExceedsDailyBudget);
    assert_eq!(f.stored().last_reset_day, TODAY);
}

// --- owner controls -------------------------------------------------------

#[test]
fn set_rules_applies_immediately_and_keeps_what_was_spent() {
    let f = Fixture::new();
    f.pay(CAP);
    f.vault.set_rules(&(20 * XLM), &(30 * XLM));
    assert_eq!(f.vault.get_state().spent_today, CAP);
    f.pay(20 * XLM);
    f.assert_pay_rejected(&f.shop, 1, Error::ExceedsDailyBudget);
}

#[test]
fn set_rules_rejects_non_positive_rules() {
    let f = Fixture::new();
    let before = f.stored();
    for (cap, budget) in [(0, BUDGET), (-1, BUDGET), (CAP, 0), (CAP, -1)] {
        assert_eq!(
            f.vault.try_set_rules(&cap, &budget),
            Err(Ok(Error::InvalidRules))
        );
    }
    assert_eq!(f.stored(), before);
}

#[test]
fn allowlist_changes_are_visible_in_the_state() {
    let f = Fixture::new();
    f.vault.add_to_allowlist(&f.attacker);
    f.vault.remove_from_allowlist(&f.shop);
    let allowlist = f.vault.get_state().allowlist;
    assert_eq!(allowlist.get(f.attacker.clone()), Some(true));
    assert_eq!(allowlist.len(), 1);
}

#[test]
fn withdraw_returns_funds_to_the_owner_even_while_paused() {
    let f = Fixture::new();
    assert_eq!(f.vault_balance(), FUNDING);
    f.vault.pause();
    f.vault.withdraw(&FUNDING);
    assert_eq!(f.vault_balance(), 0);
    assert_eq!(f.token.balance(&f.owner), 2 * FUNDING);
}

#[test]
fn withdraw_rejects_invalid_amounts() {
    let f = Fixture::new();
    for (amount, expected) in [
        (0, Error::InvalidAmount),
        (-1, Error::InvalidAmount),
        (FUNDING + 1, Error::InsufficientBalance),
    ] {
        assert_eq!(f.vault.try_withdraw(&amount), Err(Ok(expected)));
    }
    assert_eq!(f.vault_balance(), FUNDING);
}

#[test]
fn owner_actions_emit_events() {
    let f = Fixture::new();
    let id = &f.vault.address;
    let emitted = || f.env.events().all().filter_by_contract(id);

    f.vault.set_rules(&XLM, &CAP);
    let rules = RulesChanged {
        max_per_payment: XLM,
        daily_budget: CAP,
    };
    assert_eq!(emitted(), [rules.to_xdr(&f.env, id)]);

    let allowlisted = |allowed| AllowlistChanged {
        address: f.attacker.clone(),
        allowed,
    };
    f.vault.add_to_allowlist(&f.attacker);
    assert_eq!(emitted(), [allowlisted(true).to_xdr(&f.env, id)]);
    f.vault.remove_from_allowlist(&f.attacker);
    assert_eq!(emitted(), [allowlisted(false).to_xdr(&f.env, id)]);

    f.vault.pause();
    assert_eq!(
        emitted(),
        [PauseChanged { paused: true }.to_xdr(&f.env, id)]
    );
    f.vault.unpause();
    assert_eq!(
        emitted(),
        [PauseChanged { paused: false }.to_xdr(&f.env, id)]
    );
}

// --- authorization --------------------------------------------------------

#[test]
fn only_the_agent_can_pay() {
    let f = Fixture::new();
    let args = (&f.shop, XLM, f.memo());
    for signer in [&f.attacker, &f.owner] {
        f.sign_as(signer, "pay", args.clone().into_val(&f.env));
        assert_eq!(
            f.vault.try_pay(&f.shop, &XLM, &f.memo()),
            Err(Err(InvokeError::Abort))
        );
    }
    assert_eq!(f.vault_balance(), FUNDING);

    f.sign_as(&f.agent, "pay", args.into_val(&f.env));
    f.pay(XLM);
    assert_eq!(f.token.balance(&f.shop), XLM);
}

#[test]
fn only_the_owner_can_use_the_owner_functions() {
    let f = Fixture::new();
    let before = f.stored();
    let denied = Err(Err(InvokeError::Abort));
    let env = &f.env;
    for signer in [&f.attacker, &f.agent] {
        f.sign_as(signer, "set_rules", (FUNDING, FUNDING).into_val(env));
        assert_eq!(f.vault.try_set_rules(&FUNDING, &FUNDING), denied);
        f.sign_as(signer, "add_to_allowlist", (&f.attacker,).into_val(env));
        assert_eq!(f.vault.try_add_to_allowlist(&f.attacker), denied);
        f.sign_as(signer, "remove_from_allowlist", (&f.shop,).into_val(env));
        assert_eq!(f.vault.try_remove_from_allowlist(&f.shop), denied);
        f.sign_as(signer, "pause", ().into_val(env));
        assert_eq!(f.vault.try_pause(), denied);
        f.sign_as(signer, "unpause", ().into_val(env));
        assert_eq!(f.vault.try_unpause(), denied);
        f.sign_as(signer, "withdraw", (FUNDING,).into_val(env));
        assert_eq!(f.vault.try_withdraw(&FUNDING), denied);
    }
    assert_eq!(f.stored(), before);
    assert_eq!(f.vault_balance(), FUNDING);

    f.sign_as(&f.owner, "withdraw", (FUNDING,).into_val(env));
    f.vault.withdraw(&FUNDING);
    assert_eq!(f.vault_balance(), 0);
}

// --- storage lifetime -----------------------------------------------------

#[test]
fn using_the_vault_keeps_its_storage_alive() {
    let f = Fixture::new();
    f.env.ledger().with_mut(|l| l.sequence_number += 500_000);
    f.pay(XLM);
    let ttl = f
        .env
        .as_contract(&f.vault.address, || f.env.storage().instance().get_ttl());
    assert_eq!(ttl, crate::state::TTL_EXTEND_TO);
}
