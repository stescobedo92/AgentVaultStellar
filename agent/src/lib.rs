//! Library behind the `vault-agent` demo and its end-to-end tests.

pub mod config;
pub mod demo;
pub mod rejection;
pub mod vault;

/// Stroops in one XLM.
pub const XLM: i128 = 10_000_000;

/// Formats stroops as XLM without trailing zeros: `25000000` is `2.5`.
pub fn format_xlm(stroops: i128) -> String {
    let sign = if stroops < 0 { "-" } else { "" };
    let (xlm, rest) = (
        stroops.unsigned_abs() / XLM as u128,
        stroops.unsigned_abs() % XLM as u128,
    );
    if rest == 0 {
        return format!("{sign}{xlm}");
    }
    let decimals = format!("{rest:07}");
    format!("{sign}{xlm}.{}", decimals.trim_end_matches('0'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_stroops_as_xlm() {
        assert_eq!(format_xlm(0), "0");
        assert_eq!(format_xlm(5 * XLM), "5");
        assert_eq!(format_xlm(25_000_000), "2.5");
        assert_eq!(format_xlm(1), "0.0000001");
        assert_eq!(format_xlm(-15_000_000), "-1.5");
    }
}
