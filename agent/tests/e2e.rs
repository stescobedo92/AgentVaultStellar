//! Full validation against Stellar testnet. Needs a freshly deployed vault and
//! the keys from `.env`, so it only runs through `scripts/e2e`.

use anyhow::Result;
use stellar_xdr::ScVal;
use vault_agent::{
    config::Config,
    demo::{self, Summary},
    rejection::Rejection,
    vault::{address_value, Signer, State, Vault},
    XLM,
};

/// Calls that only the owner may make. Each one would hurt if it went through.
fn owner_calls(attacker: &str) -> Result<Vec<(&'static str, Vec<ScVal>)>> {
    Ok(vec![
        ("withdraw", vec![(100 * XLM).into()]),
        (
            "set_rules",
            vec![(1_000 * XLM).into(), (1_000 * XLM).into()],
        ),
        ("add_to_allowlist", vec![address_value(attacker)?]),
        ("pause", vec![]),
    ])
}

async fn assert_unauthorized(vault: &Vault, signer: &Signer, config: &Config) -> Result<()> {
    for (function, args) in owner_calls(&config.attacker)? {
        let receipt = vault.submit(signer, function, args).await?;
        println!("{function} by a non-owner: {receipt:?}");
        assert_eq!(receipt.rejection, Some(Rejection::Unauthorized));
    }
    Ok(())
}

#[tokio::test]
#[ignore = "sends real transactions to testnet; run scripts/e2e"]
async fn the_vault_enforces_every_rule_on_testnet() -> Result<()> {
    let config = Config::load()?;
    let vault = Vault::connect(&config)?;
    let owner = Signer::from_env("OWNER_SECRET")?;
    let agent = Signer::from_env("AGENT_SECRET")?;
    let attacker = Signer::from_env("ATTACKER_SECRET")?;

    // A fresh vault, exactly as scripts/deploy leaves it.
    let fresh = State {
        max_per_payment: 10 * XLM,
        daily_budget: 25 * XLM,
        spent_today: 0,
        paused: false,
    };
    assert_eq!(vault.state().await?, fresh);
    assert_eq!(vault.balance().await?, 1_000 * XLM);
    let received_before = vault.balance_of(&config.destination).await?;

    // The demo checks balances around every payment, so running the attacks at
    // the same time also proves that they never move a stroop.
    let attacks = async {
        let stolen_pay = vault.pay(&attacker, &config.destination, XLM, "x").await?;
        println!("pay by a non-agent: {stolen_pay:?}");
        assert_eq!(stolen_pay.rejection, Some(Rejection::Unauthorized));
        assert_unauthorized(&vault, &attacker, &config).await
    };
    let (summary, ()) = tokio::try_join!(demo::run(&vault, &agent, &config), attacks)?;
    assert_eq!(
        summary,
        Summary {
            accepted: 5,
            rejected: 3
        }
    );
    let spent = State {
        spent_today: 25 * XLM,
        ..fresh
    };
    assert_eq!(vault.state().await?, spent);
    assert_eq!(vault.balance().await?, 975 * XLM);
    assert_eq!(
        vault.balance_of(&config.destination).await?,
        received_before + 25 * XLM
    );

    // The agent has no owner powers either. Meanwhile the owner raises the
    // budget, hits the kill switch and takes most of the money out.
    let owner_actions = async {
        for (function, args) in [
            ("set_rules", vec![(10 * XLM).into(), (50 * XLM).into()]),
            ("pause", vec![]),
            ("withdraw", vec![(970 * XLM).into()]),
        ] {
            let receipt = vault.submit(&owner, function, args).await?;
            println!("{function} by the owner: {receipt:?}");
            assert_eq!(receipt.rejection, None);
        }
        Ok(())
    };
    tokio::try_join!(owner_actions, assert_unauthorized(&vault, &agent, &config))?;
    let paused = State {
        daily_budget: 50 * XLM,
        paused: true,
        ..spent
    };
    assert_eq!(vault.state().await?, paused);
    assert_eq!(vault.balance().await?, 5 * XLM);

    // A payment that is valid in every other way fails only while paused.
    let blocked = vault.pay(&agent, &config.destination, XLM, "x").await?;
    println!("pay while paused: {blocked:?}");
    assert_eq!(blocked.rejection, Some(Rejection::Paused));
    assert_eq!(vault.balance().await?, 5 * XLM);

    let unpaused = vault.submit(&owner, "unpause", vec![]).await?;
    assert_eq!(unpaused.rejection, None);
    let resumed = vault.pay(&agent, &config.destination, XLM, "x").await?;
    assert_eq!(resumed.rejection, None);
    assert_eq!(vault.balance().await?, 4 * XLM);

    // Within every rule, but more than the vault still holds.
    let unfunded = vault.pay(&agent, &config.destination, 5 * XLM, "x").await?;
    println!("pay more than the vault holds: {unfunded:?}");
    assert_eq!(unfunded.rejection, Some(Rejection::InsufficientBalance));
    assert_eq!(vault.balance().await?, 4 * XLM);
    assert_eq!(vault.state().await?.spent_today, 26 * XLM);
    Ok(())
}
