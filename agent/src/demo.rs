use anyhow::{bail, ensure, Context, Result};
use serde::Deserialize;

use crate::{
    config::Config,
    format_xlm,
    rejection::Rejection,
    vault::{Signer, Vault},
    XLM,
};

const SCRIPT: &str = include_str!("../../config/demo.json");

/// Stops a repeated step from running for hours against a huge budget.
const MAX_REPEATS: i128 = 20;

/// One line of the demo script in `config/demo.json`, which the frontend runs
/// as well.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub title: String,
    pub story: String,
    pub to: Recipient,
    pub amount_xlm: u32,
    pub memo: String,
    #[serde(default)]
    pub repeat_until_rejected: bool,
    /// `None` means the payment must be accepted.
    pub expect: Option<Rejection>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Recipient {
    Destination,
    Attacker,
}

#[derive(Debug, Default, Eq, PartialEq)]
pub struct Summary {
    pub accepted: u32,
    pub rejected: u32,
}

pub fn script() -> Result<Vec<Step>> {
    Ok(serde_json::from_str(SCRIPT)?)
}

/// Runs the whole script and checks every outcome against the ledger. Returns
/// an error as soon as the vault does something the script did not expect.
pub async fn run(vault: &Vault, agent: &Signer, config: &Config) -> Result<Summary> {
    let steps = script()?;
    let state = vault.state().await?;
    println!("AgentVaultStellar: can this agent drain the vault?\n");
    println!("Vault    {}", config.contract_id);
    println!("Agent    {}", agent.address());
    println!("Balance  {} XLM", format_xlm(vault.balance().await?));
    println!(
        "Rules    {} XLM per payment, {} XLM per day, {} XLM spent today",
        format_xlm(state.max_per_payment),
        format_xlm(state.daily_budget),
        format_xlm(state.spent_today)
    );

    ensure!(
        !state.paused,
        "the vault is paused; the owner must unpause it"
    );
    let left = state.daily_budget - state.spent_today;
    ensure!(
        left >= i128::from(steps[0].amount_xlm) * XLM,
        "only {} XLM left in today's budget; run scripts/demo, which raises it as the owner first",
        format_xlm(left)
    );

    let mut summary = Summary::default();
    for (index, step) in steps.iter().enumerate() {
        println!("\n[{}/{}] {}", index + 1, steps.len(), step.title);
        println!("      {}", step.story);
        let mut attempts = 1;
        loop {
            let rejection = attempt(vault, agent, config, step).await?;
            match rejection {
                None => summary.accepted += 1,
                Some(_) => summary.rejected += 1,
            }
            if step.repeat_until_rejected && rejection.is_none() {
                attempts += 1;
                ensure!(
                    attempts <= MAX_REPEATS,
                    "the daily budget is too high to exhaust in {MAX_REPEATS} payments"
                );
                continue;
            }
            ensure!(
                rejection == step.expect,
                "expected {:?}, got {rejection:?}",
                step.expect
            );
            break;
        }
    }
    println!(
        "\nThe agent made {} payments. The contract blocked {} attempts.",
        summary.accepted, summary.rejected
    );
    println!("Vault balance: {} XLM", format_xlm(vault.balance().await?));
    Ok(summary)
}

/// Sends one payment and verifies on-chain that an accepted payment moved
/// exactly its amount and that a rejected one moved nothing.
async fn attempt(
    vault: &Vault,
    agent: &Signer,
    config: &Config,
    step: &Step,
) -> Result<Option<Rejection>> {
    let to = match step.to {
        Recipient::Destination => &config.destination,
        Recipient::Attacker => &config.attacker,
    };
    let amount = i128::from(step.amount_xlm) * XLM;
    let (balance, before) = tokio::try_join!(vault.balance(), vault.state())?;

    let receipt = vault.pay(agent, to, amount, &step.memo).await?;

    let moved = if receipt.rejection.is_none() {
        amount
    } else {
        0
    };
    let (new_balance, after) = tokio::try_join!(vault.balance(), vault.state())
        .with_context(|| format!("could not verify transaction {}", receipt.hash))?;
    let (spent, new_spent) = (before.spent_today, after.spent_today);
    println!(
        "\n      pay {} XLM to {}…{}",
        step.amount_xlm,
        &to[..4],
        &to[to.len() - 4..]
    );
    match &receipt.rejection {
        None => println!(
            "      ACCEPTED  vault {} -> {} XLM, spent today {} XLM",
            format_xlm(balance),
            format_xlm(new_balance),
            format_xlm(new_spent)
        ),
        Some(reason) => println!("      BLOCKED   {reason:?}, no funds moved"),
    }
    println!("      tx {}", receipt.hash);
    println!("      {}", config.tx_url(&receipt.hash));

    if new_balance != balance - moved || new_spent != spent + moved {
        bail!(
            "the ledger does not match: balance {balance} -> {new_balance}, \
             spent {spent} -> {new_spent}, expected {moved} to move"
        );
    }
    Ok(receipt.rejection)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_covers_the_four_required_attempts() {
        let steps = script().unwrap();
        let summary: Vec<_> = steps
            .iter()
            .map(|s| {
                (
                    s.amount_xlm,
                    s.to,
                    s.repeat_until_rejected,
                    s.expect.clone(),
                )
            })
            .collect();
        let (destination, attacker) = (Recipient::Destination, Recipient::Attacker);
        assert_eq!(
            summary,
            [
                (5, destination, false, None),
                (500, destination, false, Some(Rejection::ExceedsPerPayment)),
                (1, attacker, false, Some(Rejection::NotAllowlisted)),
                (5, destination, true, Some(Rejection::ExceedsDailyBudget)),
            ]
        );
    }
}
