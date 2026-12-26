use std::{
    str::FromStr,
    sync::atomic::{AtomicU32, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{anyhow, bail, Context, Result};
use ed25519_dalek::{Signer as _, SigningKey};
use sha2::{Digest, Sha256};
use stellar_rpc_client::{AuthMode, Client, SimulateTransactionResponse};
use stellar_xdr::{
    DecoratedSignature, Hash, HostFunction, InvokeContractArgs, InvokeHostFunctionOp, Memo,
    MuxedAccount, Operation, OperationBody, Preconditions, ScAddress, ScMap, ScString, ScSymbol,
    ScVal, SequenceNumber, Signature, SignatureHint, SorobanAuthorizationEntry,
    SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
    SorobanTransactionData, TimeBounds, TimePoint, Transaction, TransactionEnvelope,
    TransactionExt, TransactionV1Envelope, Uint256,
};

use crate::{config::Config, rejection::Rejection};

/// Bid, in stroops, to get into the next ledger. The network charges less when
/// it is not congested.
const INCLUSION_FEE: u32 = 10_000;
/// A transaction that is not in a ledger after this long can never be.
const VALID_FOR: Duration = Duration::from_secs(60);
const POLL_INTERVAL: Duration = Duration::from_secs(1);

/// An account that signs its own transactions.
pub struct Signer(SigningKey);

impl Signer {
    pub fn from_env(variable: &str) -> Result<Self> {
        let secret = std::env::var(variable)
            .with_context(|| format!("{variable} is not set; scripts/deploy writes it to .env"))?;
        let key = stellar_strkey::ed25519::PrivateKey::from_string(secret.trim())
            .map_err(|_| anyhow!("{variable} is not a valid Stellar secret key"))?;
        Ok(Self(SigningKey::from_bytes(&key.0)))
    }

    pub fn address(&self) -> String {
        stellar_strkey::ed25519::PublicKey(self.public_key())
            .to_string()
            .as_str()
            .to_owned()
    }

    fn public_key(&self) -> [u8; 32] {
        self.0.verifying_key().to_bytes()
    }

    fn sign(&self, tx: Transaction, network_id: [u8; 32]) -> Result<TransactionEnvelope> {
        let signature = self.0.sign(&tx.hash(network_id)?);
        let [.., a, b, c, d] = self.public_key();
        Ok(TransactionEnvelope::Tx(TransactionV1Envelope {
            tx,
            signatures: vec![DecoratedSignature {
                hint: SignatureHint([a, b, c, d]),
                signature: Signature(signature.to_bytes().try_into()?),
            }]
            .try_into()?,
        }))
    }
}

/// The part of `get_state` the agent cares about.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct State {
    pub max_per_payment: i128,
    pub daily_budget: i128,
    pub spent_today: i128,
    pub paused: bool,
}

impl State {
    fn decode(value: &ScVal) -> Result<Self> {
        let ScVal::Map(Some(map)) = value else {
            bail!("get_state did not return a map");
        };
        Ok(Self {
            max_per_payment: as_i128(field(map, "max_per_payment")?)?,
            daily_budget: as_i128(field(map, "daily_budget")?)?,
            spent_today: as_i128(field(map, "spent_today")?)?,
            paused: matches!(field(map, "paused")?, ScVal::Bool(true)),
        })
    }
}

fn field<'a>(map: &'a ScMap, name: &str) -> Result<&'a ScVal> {
    map.iter()
        .find(
            |entry| matches!(&entry.key, ScVal::Symbol(key) if key.0.as_slice() == name.as_bytes()),
        )
        .map(|entry| &entry.val)
        .with_context(|| format!("the contract state has no field '{name}'"))
}

fn as_i128(value: &ScVal) -> Result<i128> {
    match value {
        ScVal::I128(parts) => Ok(parts.into()),
        other => bail!("expected an i128, got {other:?}"),
    }
}

/// A transaction that made it into a ledger.
#[derive(Clone, Debug)]
pub struct Receipt {
    pub hash: String,
    /// `None` if the contract accepted the call.
    pub rejection: Option<Rejection>,
}

/// A connection to one deployed vault.
pub struct Vault {
    rpc: Client,
    network_id: [u8; 32],
    contract: ScAddress,
    token: ScAddress,
    /// Newest ledger we wrote to. Nodes behind it would return old state.
    last_write: AtomicU32,
}

impl Vault {
    pub fn connect(config: &Config) -> Result<Self> {
        Ok(Self {
            rpc: Client::new(&config.rpc_url)?,
            network_id: Sha256::digest(&config.network_passphrase).into(),
            contract: ScAddress::from_str(&config.contract_id)?,
            token: ScAddress::from_str(&config.token_id)?,
            last_write: AtomicU32::new(0),
        })
    }

    pub async fn state(&self) -> Result<State> {
        let call = invocation(&self.contract, "get_state", vec![])?;
        State::decode(&self.read(call).await?)
    }

    pub async fn balance(&self) -> Result<i128> {
        let vault = ScVal::Address(self.contract.clone());
        self.token_balance(vault).await
    }

    pub async fn balance_of(&self, address: &str) -> Result<i128> {
        self.token_balance(address_value(address)?).await
    }

    async fn token_balance(&self, holder: ScVal) -> Result<i128> {
        as_i128(
            &self
                .read(invocation(&self.token, "balance", vec![holder])?)
                .await?,
        )
    }

    pub async fn pay(
        &self,
        signer: &Signer,
        to: &str,
        amount: i128,
        memo: &str,
    ) -> Result<Receipt> {
        let args = vec![
            address_value(to)?,
            amount.into(),
            ScVal::String(ScString(memo.try_into()?)),
        ];
        self.submit(signer, "pay", args).await
    }

    /// Signs and submits a vault call and waits for its result.
    ///
    /// Wallets normally stop when the simulation fails. This one submits
    /// anyway, so that every rejection is a real transaction that anyone can
    /// look up, and the verdict always comes from the ledger.
    pub async fn submit(
        &self,
        signer: &Signer,
        function: &str,
        args: Vec<ScVal>,
    ) -> Result<Receipt> {
        let call = invocation(&self.contract, function, args)?;
        let account = self.rpc.get_account(&signer.address()).await?;
        let mut tx = transaction(signer.public_key(), account.seq_num.0 + 1, call)?;

        let simulation = self.simulate(&tx).await?;
        let resources = if simulation.error.is_none() {
            simulation.transaction_data()?
        } else {
            self.rejection_resources().await?
        };
        tx.fee = INCLUSION_FEE + u32::try_from(resources.resource_fee)?;
        tx.ext = TransactionExt::V1(resources);

        let hash = self
            .rpc
            .send_transaction(&signer.sign(tx, self.network_id)?)
            .await?;
        self.wait_for(&hash).await
    }

    /// Resources for a call that is going to be rejected. The contract refuses
    /// it after reading its own state, which is exactly what `get_state` does,
    /// so that call's footprint fits. The rest is padded because a rejection
    /// also checks a signature and builds an error.
    async fn rejection_resources(&self) -> Result<SorobanTransactionData> {
        let call = invocation(&self.contract, "get_state", vec![])?;
        let simulation = self.simulate(&transaction([0; 32], 0, call)?).await?;
        let mut data = simulation.transaction_data()?;
        data.resources.instructions *= 3;
        data.resource_fee *= 3;
        Ok(data)
    }

    async fn read(&self, call: InvokeContractArgs) -> Result<ScVal> {
        let simulation = self.simulate(&transaction([0; 32], 0, call)?).await?;
        if let Some(error) = simulation.error {
            bail!("the contract could not be read: {error}");
        }
        let result = simulation.results()?.into_iter().next();
        Ok(result.context("the simulation returned no result")?.xdr)
    }

    /// Simulates against a node that has already seen our last write.
    async fn simulate(&self, tx: &Transaction) -> Result<SimulateTransactionResponse> {
        let envelope = TransactionEnvelope::Tx(TransactionV1Envelope {
            tx: tx.clone(),
            signatures: Default::default(),
        });
        loop {
            let simulation = self
                .rpc
                .simulate_transaction_envelope(&envelope, Some(AuthMode::Enforce))
                .await?;
            if simulation.latest_ledger >= self.last_write.load(Ordering::Relaxed) {
                return Ok(simulation);
            }
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    async fn wait_for(&self, hash: &Hash) -> Result<Receipt> {
        let deadline = tokio::time::Instant::now() + VALID_FOR + Duration::from_secs(10);
        while tokio::time::Instant::now() < deadline {
            let response = self.rpc.get_transaction(hash).await?;
            let rejection = match response.status.as_str() {
                "SUCCESS" => None,
                "FAILED" => Some(Rejection::from_diagnostics(
                    &response.events.diagnostic_events,
                )),
                _ => {
                    tokio::time::sleep(POLL_INTERVAL).await;
                    continue;
                }
            };
            let ledger = response.ledger.unwrap_or_default();
            self.last_write.fetch_max(ledger, Ordering::Relaxed);
            return Ok(Receipt {
                hash: hash.to_string(),
                rejection,
            });
        }
        bail!("transaction {hash} was not included in a ledger")
    }
}

pub fn address_value(address: &str) -> Result<ScVal> {
    Ok(ScVal::Address(ScAddress::from_str(address)?))
}

fn invocation(
    contract: &ScAddress,
    function: &str,
    args: Vec<ScVal>,
) -> Result<InvokeContractArgs> {
    Ok(InvokeContractArgs {
        contract_address: contract.clone(),
        function_name: ScSymbol(function.try_into()?),
        args: args.try_into()?,
    })
}

/// A transaction with a single contract call, authorized by its source account.
fn transaction(source: [u8; 32], sequence: i64, call: InvokeContractArgs) -> Result<Transaction> {
    let expires = SystemTime::now().duration_since(UNIX_EPOCH)? + VALID_FOR;
    let auth = SorobanAuthorizationEntry {
        credentials: SorobanCredentials::SourceAccount,
        root_invocation: SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(call.clone()),
            sub_invocations: Default::default(),
        },
    };
    let operation = Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::InvokeContract(call),
            auth: vec![auth].try_into()?,
        }),
    };
    Ok(Transaction {
        source_account: MuxedAccount::Ed25519(Uint256(source)),
        fee: INCLUSION_FEE,
        seq_num: SequenceNumber(sequence),
        cond: Preconditions::Time(TimeBounds {
            min_time: TimePoint(0),
            max_time: TimePoint(expires.as_secs()),
        }),
        memo: Memo::None,
        operations: vec![operation].try_into()?,
        ext: TransactionExt::V0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use stellar_xdr::ScMapEntry;

    #[test]
    fn decodes_the_contract_state_by_field_name() {
        let entries = [
            ("daily_budget", ScVal::from(250_i128)),
            ("max_per_payment", ScVal::from(-1_i128)),
            ("paused", ScVal::Bool(true)),
            ("spent_today", ScVal::from(i128::MAX)),
        ]
        .map(|(key, val)| ScMapEntry {
            key: ScVal::Symbol(ScSymbol(key.try_into().unwrap())),
            val,
        });
        let map = ScVal::Map(Some(ScMap(entries.to_vec().try_into().unwrap())));
        assert_eq!(
            State::decode(&map).unwrap(),
            State {
                max_per_payment: -1,
                daily_budget: 250,
                spent_today: i128::MAX,
                paused: true,
            }
        );
        assert!(State::decode(&ScVal::Void).is_err());
    }
}
