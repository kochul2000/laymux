//! A pane ID can outlive its PTY. Compare the proof restored on daemon
//! adoption before ranking any provider candidates (ADR-0408).
use std::collections::HashMap;

#[derive(Default)]
pub(crate) struct Owners(HashMap<String, String>);

impl Owners {
    #[cfg(any(windows, test))]
    pub(crate) fn register(&mut self, id: &str, token: &str) {
        use sha2::{Digest, Sha256};
        let digest = if token.is_empty() {
            String::new()
        } else {
            format!("{:x}", Sha256::digest(token))
        };
        self.0.insert(id.to_owned(), digest);
    }

    #[cfg(windows)]
    pub(crate) fn register_session(
        &mut self,
        id: &str,
        session: &crate::terminal::TerminalSession,
    ) {
        #[cfg(test)]
        if let Some(digest) = &session.diagnostic_wsl_owner {
            self.0.insert(id.to_owned(), digest.clone());
            return;
        }
        self.register(id, &session.agent_hook_token);
    }

    /// Missing evidence cannot eliminate a possible current conversation.
    pub(crate) fn owns(&self, id: &str, digest: &str) -> Result<bool, Unverified> {
        let expected = self.0.get(id).ok_or(Unverified)?;
        if expected.is_empty()
            || digest.len() != 64
            || !digest
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(Unverified);
        }
        Ok(digest == expected)
    }
}

#[derive(Debug)]
pub(crate) struct Unverified;
