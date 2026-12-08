//! `tenant:pixel_auth` (Pixel Place): the WebSocket connect hook that lets
//! anonymous guests in.
//!
//! The page makes up a token `guest.<hex>` (32 to 128 lowercase hex
//! characters from the browser's random generator, kept in localStorage)
//! and connects to `/v1/ws?installation=<websocket installation>` with it.
//! The connection opens as `guest-` followed by the first 16 hex characters
//! of the token's SHA-256, so the same browser keeps its identity and nobody
//! can pick someone else's, for an hour. There is no filter: the canvas is
//! one shared space, and what a guest may read and send is bounded by the
//! websocket installation's grants (`tenant:pixel_event.placed` only).
//! Every other token is refused.

use sha2::{Digest, Sha256};
use trestap::ext::{self, AuthAnswer, AuthCall, Extension, RawRequest, Response};

pub const PREFIX: &str = "guest.";
pub const MIN_HEX: usize = 32;
pub const MAX_HEX: usize = 128;
/// A connection lives this long, then the page reconnects.
pub const LIFETIME_MICROS: i64 = 3_600_000_000;

/// The identity of a well-formed guest token, else why it is refused.
pub fn identity(token: &str) -> Result<String, &'static str> {
    let hex = token
        .strip_prefix(PREFIX)
        .ok_or("not a guest token (`guest.<hex>`)")?;
    if !(MIN_HEX..=MAX_HEX).contains(&hex.len()) {
        return Err("a guest token holds 32 to 128 hex characters");
    }
    if !hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err("a guest token holds lowercase hex characters only");
    }
    let digest = Sha256::digest(token.as_bytes());
    let mut id = String::from("guest-");
    for b in &digest[..8] {
        id.push_str(&format!("{b:02x}"));
    }
    Ok(id)
}

/// The answer for `token` at `now_micros`.
pub fn answer(token: &str, now_micros: i64) -> AuthAnswer {
    match identity(token) {
        Ok(identity) => AuthAnswer::Allow {
            identity,
            filter: None,
            expires_at: now_micros.saturating_add(LIFETIME_MICROS),
        },
        Err(reason) => AuthAnswer::refuse(reason),
    }
}

pub struct PixelAuth;

impl Extension for PixelAuth {
    fn call(_req: RawRequest) -> Response {
        Response::fail("tenant:pixel_auth has no function calls")
    }

    fn authenticate(call: AuthCall) -> AuthAnswer {
        match ext::now() {
            Ok(now) => answer(&call.request.token, now),
            Err(e) => AuthAnswer::refuse(format!("no clock: {e:?}")),
        }
    }
}

trestap::export_extension!(PixelAuth);

#[cfg(test)]
mod tests {
    use super::*;

    const HEX64: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn a_guest_token_is_let_in_for_an_hour_without_a_filter() {
        match answer(&format!("guest.{HEX64}"), 1_000) {
            AuthAnswer::Allow { identity, filter, expires_at } => {
                assert!(identity.starts_with("guest-"), "{identity}");
                assert_eq!(identity.len(), "guest-".len() + 16);
                assert_eq!(filter, None);
                assert_eq!(expires_at, 1_000 + LIFETIME_MICROS);
            }
            other => panic!("refused: {other:?}"),
        }
    }

    #[test]
    fn the_identity_is_stable_and_per_token() {
        let a = format!("guest.{HEX64}");
        let b = format!("guest.{}", "f".repeat(64));
        assert_eq!(identity(&a).unwrap(), identity(&a).unwrap());
        assert_ne!(identity(&a).unwrap(), identity(&b).unwrap());
    }

    #[test]
    fn the_hex_length_is_bounded() {
        assert!(identity(&format!("guest.{}", "a".repeat(31))).is_err());
        assert!(identity(&format!("guest.{}", "a".repeat(32))).is_ok());
        assert!(identity(&format!("guest.{}", "a".repeat(128))).is_ok());
        assert!(identity(&format!("guest.{}", "a".repeat(129))).is_err());
    }

    #[test]
    fn other_tokens_are_refused() {
        for token in [
            "",
            "guest.",
            HEX64,
            &format!("Guest.{HEX64}"),
            &format!("guest:{HEX64}"),
            &format!("guest.{}", HEX64.to_uppercase()),
            &format!("guest.{HEX64}g"),
            "trestap_t_secret",
        ] {
            assert!(
                matches!(answer(token, 0), AuthAnswer::Refuse { .. }),
                "{token:?} was let in"
            );
        }
    }
}
