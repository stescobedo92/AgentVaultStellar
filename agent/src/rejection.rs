use serde::Deserialize;
use stellar_xdr::{ContractEventBody, DiagnosticEvent, ScError, ScVal};

/// Why the vault refused a call, decoded from the failed transaction.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub enum Rejection {
    AlreadyInitialized,
    NotInitialized,
    Paused,
    InvalidAmount,
    ExceedsPerPayment,
    NotAllowlisted,
    ExceedsDailyBudget,
    InvalidRules,
    InvalidAgent,
    InsufficientBalance,
    /// The signer is not the account the function requires.
    Unauthorized,
    #[serde(skip)]
    Other(String),
}

impl Rejection {
    /// Mirrors the contract's `Error` enum; a test keeps both in sync.
    pub fn from_code(code: u32) -> Self {
        match code {
            1 => Self::AlreadyInitialized,
            2 => Self::NotInitialized,
            3 => Self::Paused,
            4 => Self::InvalidAmount,
            5 => Self::ExceedsPerPayment,
            6 => Self::NotAllowlisted,
            7 => Self::ExceedsDailyBudget,
            8 => Self::InvalidRules,
            9 => Self::InvalidAgent,
            10 => Self::InsufficientBalance,
            other => Self::Other(format!("contract error #{other}")),
        }
    }

    /// The first error the host reported while executing the transaction.
    pub fn from_diagnostics(events: &[DiagnosticEvent]) -> Self {
        let error = events.iter().find_map(|event| {
            let ContractEventBody::V0(body) = &event.event.body;
            body.topics.iter().find_map(|topic| match topic {
                ScVal::Error(error) => Some(error),
                _ => None,
            })
        });
        match error {
            Some(ScError::Contract(code)) => Self::from_code(*code),
            Some(ScError::Auth(_)) => Self::Unauthorized,
            Some(other) => Self::Other(format!("{other:?}")),
            None => Self::Other("no diagnostics".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stellar_xdr::{
        ContractEvent, ContractEventType, ContractEventV0, ExtensionPoint, ScErrorCode, ScSymbol,
    };

    const CONTRACT_ERRORS: &str = include_str!("../../contracts/agent_vault_stellar/src/error.rs");

    fn event(topics: Vec<ScVal>) -> DiagnosticEvent {
        DiagnosticEvent {
            in_successful_contract_call: false,
            event: ContractEvent {
                ext: ExtensionPoint::V0,
                contract_id: None,
                type_: ContractEventType::Diagnostic,
                body: ContractEventBody::V0(ContractEventV0 {
                    topics: topics.try_into().unwrap(),
                    data: ScVal::Void,
                }),
            },
        }
    }

    fn symbol(name: &str) -> ScVal {
        ScVal::Symbol(ScSymbol(name.try_into().unwrap()))
    }

    #[test]
    fn knows_every_error_the_contract_defines() {
        let variants: Vec<(String, u32)> = CONTRACT_ERRORS
            .lines()
            .filter_map(|line| line.trim().strip_suffix(',')?.split_once(" = "))
            .map(|(name, code)| (name.to_string(), code.parse().unwrap()))
            .collect();
        assert_eq!(variants.len(), 10);
        for (name, code) in variants {
            assert_eq!(format!("{:?}", Rejection::from_code(code)), name);
        }
        assert_eq!(
            Rejection::from_code(99),
            Rejection::Other("contract error #99".into())
        );
    }

    #[test]
    fn reads_the_contract_error_from_the_diagnostics() {
        let events = [
            event(vec![symbol("fn_call")]),
            event(vec![symbol("error"), ScVal::Error(ScError::Contract(5))]),
            event(vec![
                symbol("error"),
                ScVal::Error(ScError::Context(ScErrorCode::InvalidAction)),
            ]),
        ];
        assert_eq!(
            Rejection::from_diagnostics(&events),
            Rejection::ExceedsPerPayment
        );
    }

    #[test]
    fn reads_a_failed_authorization_from_the_diagnostics() {
        let events = [event(vec![
            symbol("error"),
            ScVal::Error(ScError::Auth(ScErrorCode::InvalidAction)),
        ])];
        assert_eq!(
            Rejection::from_diagnostics(&events),
            Rejection::Unauthorized
        );
    }

    #[test]
    fn never_hides_a_failure_it_cannot_explain() {
        assert_eq!(
            Rejection::from_diagnostics(&[]),
            Rejection::Other("no diagnostics".into())
        );
    }
}
