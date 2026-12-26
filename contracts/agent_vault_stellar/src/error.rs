use soroban_sdk::contracterror;

/// Every way the vault can refuse a request. The codes are part of the public
/// interface: the agent and the frontend decode them from failed transactions.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Paused = 3,
    InvalidAmount = 4,
    ExceedsPerPayment = 5,
    NotAllowlisted = 6,
    ExceedsDailyBudget = 7,
    InvalidRules = 8,
    InvalidAgent = 9,
    InsufficientBalance = 10,
}
