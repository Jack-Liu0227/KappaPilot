//! Optional Tavily web-search configuration. Keys live only in the OS keychain.
use crate::{env::Env, secrets};
use reqwest::{blocking::Client, redirect::Policy, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::Read, time::Duration};

const TAVILY_SEARCH: &str = "https://api.tavily.com/search";
const TAVILY_HOST: &str = "api.tavily.com";
const MAX_BODY: u64 = 512 * 1024;
const SECRET_ID: &str = "search.tavily";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TavilyErrorCode {
    NotConfigured,
    InvalidKey,
    RateLimited,
    Unavailable,
    InvalidQuery,
    InvalidResponse,
    CredentialStoreUnavailable,
    DesktopOnly,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct TavilyError {
    pub code: TavilyErrorCode,
}

impl std::fmt::Display for TavilyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self.code {
            TavilyErrorCode::NotConfigured => "Tavily is not configured.",
            TavilyErrorCode::InvalidKey => "The Tavily API key was rejected.",
            TavilyErrorCode::RateLimited => "Tavily rate-limited the request. Try again later.",
            TavilyErrorCode::Unavailable => "Tavily search is unavailable.",
            TavilyErrorCode::InvalidQuery => "Enter a non-empty test query.",
            TavilyErrorCode::InvalidResponse => "Tavily returned an invalid response.",
            TavilyErrorCode::CredentialStoreUnavailable => {
                "The operating system credential store is unavailable."
            }
            TavilyErrorCode::DesktopOnly => "Manage the Tavily API key in the desktop app.",
        })
    }
}
impl std::error::Error for TavilyError {}
impl From<secrets::SecretError> for TavilyError {
    fn from(_: secrets::SecretError) -> Self {
        error(TavilyErrorCode::CredentialStoreUnavailable)
    }
}

fn error(code: TavilyErrorCode) -> TavilyError {
    TavilyError { code }
}

fn default_true() -> bool {
    true
}

fn is_true(value: &bool) -> bool {
    *value
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct TavilyStatus {
    pub configured: bool,
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TavilyTestResult {
    pub result_count: usize,
}

fn enabled_flag_file(env: &Env) -> Option<std::path::PathBuf> {
    crate::runtime::runtime_root(env)
        .ok()
        .map(|root| root.join("tavily-enabled.txt"))
}

pub fn is_enabled(env: &Env) -> bool {
    let Some(path) = enabled_flag_file(env) else {
        return true;
    };
    !matches!(
        std::fs::read_to_string(path).ok().as_deref().map(str::trim),
        Some("false")
    )
}

pub fn active_key(env: &Env) -> Option<String> {
    if !is_enabled(env) {
        return None;
    }
    secrets::read(env, SECRET_ID)
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn status(env: &Env) -> Result<TavilyStatus, TavilyError> {
    let configured = secrets::read(env, SECRET_ID)?.is_some_and(|s| !s.trim().is_empty());
    Ok(TavilyStatus {
        configured,
        enabled: if configured { is_enabled(env) } else { true },
    })
}

pub fn set_enabled(env: &Env, enabled: bool) -> Result<TavilyStatus, TavilyError> {
    let configured = secrets::read(env, SECRET_ID)?.is_some_and(|s| !s.trim().is_empty());
    let path = enabled_flag_file(env).ok_or(error(TavilyErrorCode::Unavailable))?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| error(TavilyErrorCode::Unavailable))?;
    }
    if enabled {
        if path.exists() {
            let _ = std::fs::remove_file(&path);
        }
    } else {
        std::fs::write(&path, b"false").map_err(|_| error(TavilyErrorCode::Unavailable))?;
    }
    Ok(TavilyStatus {
        configured,
        enabled: if configured { enabled } else { true },
    })
}

pub fn save_key(env: &Env, key: &str) -> Result<TavilyStatus, TavilyError> {
    let key = key.trim();
    if key.is_empty() || key.len() > 512 || key.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(error(TavilyErrorCode::InvalidKey));
    }
    secrets::write(env, SECRET_ID, key)?;
    if let Some(path) = enabled_flag_file(env) {
        if path.exists() {
            let _ = std::fs::remove_file(&path);
        }
    }
    Ok(TavilyStatus {
        configured: true,
        enabled: true,
    })
}

pub fn delete_key(env: &Env) -> Result<TavilyStatus, TavilyError> {
    secrets::delete(env, SECRET_ID)?;
    if let Some(path) = enabled_flag_file(env) {
        if path.exists() {
            let _ = std::fs::remove_file(&path);
        }
    }
    Ok(TavilyStatus {
        configured: false,
        enabled: true,
    })
}

fn client() -> Result<Client, TavilyError> {
    Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(10))
        .user_agent("KappaPilot/tavily")
        .build()
        .map_err(|_| error(TavilyErrorCode::Unavailable))
}

fn check_source(url: &Url) -> Result<(), TavilyError> {
    if url.scheme() != "https"
        || url.host_str() != Some(TAVILY_HOST)
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(error(TavilyErrorCode::InvalidResponse));
    }
    Ok(())
}

fn read_json(reader: impl Read) -> Result<Value, TavilyError> {
    let mut bytes = Vec::new();
    reader
        .take(MAX_BODY + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| error(TavilyErrorCode::Unavailable))?;
    if bytes.len() as u64 > MAX_BODY {
        return Err(error(TavilyErrorCode::InvalidResponse));
    }
    serde_json::from_slice(&bytes).map_err(|_| error(TavilyErrorCode::InvalidResponse))
}

pub fn test_key(env: &Env, query: &str) -> Result<TavilyTestResult, TavilyError> {
    let query = query.trim();
    if query.is_empty() || query.len() > 256 || query.chars().any(char::is_control) {
        return Err(error(TavilyErrorCode::InvalidQuery));
    }
    let secret = secrets::read(env, SECRET_ID)?
        .filter(|s| !s.trim().is_empty())
        .ok_or(error(TavilyErrorCode::NotConfigured))?;
    if !is_enabled(env) {
        return Err(error(TavilyErrorCode::NotConfigured));
    }
    let url = Url::parse(TAVILY_SEARCH).map_err(|_| error(TavilyErrorCode::Unavailable))?;
    check_source(&url)?;
    let body_bytes = serde_json::to_vec(&json!({
        "query": query,
        "max_results": 1,
        "topic": "general"
    }))
    .map_err(|_| error(TavilyErrorCode::Unavailable))?;
    let response = client()?
        .post(url)
        .bearer_auth(secret.trim())
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body_bytes)
        .send()
        .map_err(|_| error(TavilyErrorCode::Unavailable))?;
    check_source(response.url())?;
    let status = response.status();
    if !status.is_success() {
        return Err(error(match status.as_u16() {
            401 | 403 => TavilyErrorCode::InvalidKey,
            429 => TavilyErrorCode::RateLimited,
            _ => TavilyErrorCode::Unavailable,
        }));
    }
    if response.content_length().is_some_and(|n| n > MAX_BODY) {
        return Err(error(TavilyErrorCode::InvalidResponse));
    }
    let body = read_json(response)?;
    let results = body
        .get("results")
        .and_then(Value::as_array)
        .ok_or(error(TavilyErrorCode::InvalidResponse))?;
    Ok(TavilyTestResult {
        result_count: results.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_or_blank_keys_and_queries() {
        let root = std::env::temp_dir().join(format!(
            "osd-tavily-check-{}",
            crate::runtime::random_hex(8)
        ));
        let env = Env::new(root.clone(), root, None, "test".into());
        assert_eq!(save_key(&env, "   ").unwrap_err().code, TavilyErrorCode::InvalidKey);
        assert_eq!(save_key(&env, "bad key").unwrap_err().code, TavilyErrorCode::InvalidKey);
        assert_eq!(test_key(&env, "   ").unwrap_err().code, TavilyErrorCode::InvalidQuery);
    }
}
