use anyhow::{Context, Result};
use serde::Deserialize;

/// The public IDs written by `scripts/deploy`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub network_passphrase: String,
    pub rpc_url: String,
    pub explorer_url: String,
    pub contract_id: String,
    pub token_id: String,
    pub destination: String,
    pub attacker: String,
}

impl Config {
    /// Reads `CONFIG_FILE`, or `config/testnet.json` by default.
    pub fn load() -> Result<Self> {
        let path = std::env::var("CONFIG_FILE").unwrap_or_else(|_| "config/testnet.json".into());
        let json = std::fs::read_to_string(&path)
            .with_context(|| format!("cannot read {path}; run scripts/deploy first"))?;
        serde_json::from_str(&json).with_context(|| format!("{path} is not a valid config"))
    }

    pub fn tx_url(&self, hash: &str) -> String {
        format!("{}/tx/{hash}", self.explorer_url)
    }
}
