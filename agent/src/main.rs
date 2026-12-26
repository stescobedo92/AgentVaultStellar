use anyhow::Result;
use vault_agent::{
    config::Config,
    demo,
    vault::{Signer, Vault},
};

#[tokio::main]
async fn main() -> Result<()> {
    let config = Config::load()?;
    let agent = Signer::from_env("AGENT_SECRET")?;
    demo::run(&Vault::connect(&config)?, &agent, &config).await?;
    Ok(())
}
