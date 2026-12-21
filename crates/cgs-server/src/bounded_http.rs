//! Bounded streaming readers for upstream `reqwest::Response` bodies.
//!
//! Prevents unbounded memory allocation / OOM when an upstream HTTP server
//! returns an unexpectedly large response (either with a large `Content-Length`
//! header or via chunked transfer encoding without `Content-Length`).

use axum::http::StatusCode;
use bytes::Bytes;
use std::fmt;
use std::time::Duration;

/// Default maximum upstream payload for JSON/XML/TAP metadata responses (8 MiB).
pub const MAX_UPSTREAM_METADATA_BYTES: usize = 8 * 1024 * 1024;

/// Default maximum upstream payload for reverse-proxy / binary cutout responses (64 MiB).
pub const MAX_UPSTREAM_BINARY_BYTES: usize = 64 * 1024 * 1024;

/// Maximum upstream payload for 5-level `RGBA8` `256^3` multilevel volume responses
/// (`5 * 4 * 256^3 = 320 MiB`).
pub const MAX_UPSTREAM_MULTILEVEL_VOLUME_BYTES: usize = 320 * 1024 * 1024;

/// Default wall-clock deadline for streaming an upstream response body.
pub const DEFAULT_BODY_READ_TIMEOUT: Duration = Duration::from_secs(300);

/// Hard upper bound for caller-supplied response body read timeouts.
pub const MAX_BODY_READ_TIMEOUT: Duration = Duration::from_secs(600);

/// Hard upper bound for HTTP redirect hops allowed by [`bounded_redirect_policy`].
pub const MAX_REDIRECT_HOPS: usize = 5;

/// Maximum initial `Vec` pre-allocation from a declared `Content-Length` header.
/// Caps upfront allocation so a lying `Content-Length` on a short/aborted stream
/// cannot force an immediate multi-megabyte allocation.
const MAX_INITIAL_ALLOC_BYTES: usize = 256 * 1024;

/// Maximum characters emitted in sanitized transport error messages.
const MAX_ERROR_MESSAGE_CHARS: usize = 512;

/// Errors returned while reading a bounded upstream HTTP response body.
#[derive(Debug)]
pub enum BoundedReadError {
    /// Declared `Content-Length` or streamed body exceeded `limit` bytes.
    TooLarge { limit: usize, observed: u64 },
    /// Disallowed URL scheme (non-`http`/`https`), missing host, or invalid URL.
    InvalidUrl(String),
    /// Streaming the upstream response body exceeded `timeout`.
    TimedOut { timeout: Duration },
    /// Underlying `reqwest` transport or stream error.
    Transport(reqwest::Error),
    /// Response payload was not valid UTF-8 (for [`read_bounded_text`]).
    InvalidUtf8(std::string::FromUtf8Error),
}

impl BoundedReadError {
    /// Returns `true` if the response was rejected for exceeding the byte cap.
    pub fn is_too_large(&self) -> bool {
        matches!(self, Self::TooLarge { .. })
    }

    /// Suggested HTTP status code when translating this error to a client response.
    pub fn status_code(&self) -> StatusCode {
        match self {
            Self::TooLarge { .. } => StatusCode::PAYLOAD_TOO_LARGE,
            Self::TimedOut { .. } => StatusCode::GATEWAY_TIMEOUT,
            Self::InvalidUrl(_) | Self::Transport(_) | Self::InvalidUtf8(_) => {
                StatusCode::BAD_GATEWAY
            }
        }
    }
}

impl fmt::Display for BoundedReadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooLarge { limit, observed } => write!(
                f,
                "upstream response exceeded byte limit ({observed} > {limit} bytes)"
            ),
            Self::InvalidUrl(msg) => write!(f, "invalid upstream URL: {msg}"),
            Self::TimedOut { timeout } => {
                write!(f, "upstream response body timed out after {timeout:?}")
            }
            Self::Transport(err) => {
                let sanitized = redact_transport_message(&err.to_string(), err.url());
                write!(f, "{sanitized}")
            }
            Self::InvalidUtf8(err) => write!(f, "upstream response was not valid UTF-8: {err}"),
        }
    }
}

impl std::error::Error for BoundedReadError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::TooLarge { .. }
            | Self::InvalidUrl(_)
            | Self::TimedOut { .. }
            | Self::Transport(_) => None,
            Self::InvalidUtf8(err) => Some(err),
        }
    }
}

/// Format a URL for error messages with userinfo, query string, and fragment removed so
/// credentials and API tokens never leak into logs or HTTP responses.
pub fn redact_url_for_error(url: &reqwest::Url) -> String {
    let mut cleaned = url.clone();
    let _ = cleaned.set_username("");
    let _ = cleaned.set_password(None);
    cleaned.set_query(None);
    cleaned.set_fragment(None);
    cleaned.into()
}

fn is_url_boundary(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '"' | '\'' | ')' | ']' | '>' | ',' | ';')
}

fn is_kv_delimiter(byte: u8) -> bool {
    byte.is_ascii_whitespace()
        || matches!(
            byte,
            b'?' | b'&' | b';' | b'"' | b'\'' | b'(' | b'[' | b'{' | b','
        )
}

fn is_url_prefix_boundary(byte: u8) -> bool {
    byte.is_ascii_whitespace()
        || matches!(
            byte,
            b'"' | b'\'' | b'(' | b'[' | b'{' | b'<' | b'=' | b':' | b',' | b';'
        )
}

fn match_url_scheme_len(rest: &str) -> Option<usize> {
    let bytes = rest.as_bytes();
    if bytes.len() < 5 || !bytes[0].is_ascii_alphabetic() {
        return None;
    }
    let max_scan = bytes.len().min(32);
    let mut j = 1;
    while j < max_scan {
        let b = bytes[j];
        if b == b':' {
            if j >= 2 && bytes.get(j + 1..j + 3) == Some(b"//") {
                return Some(j + 3);
            }
            return None;
        }
        if !(b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.')) {
            return None;
        }
        j += 1;
    }
    None
}

pub(crate) fn redact_url_substrings(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < input.len() {
        let rest = &input[i..];
        let at_boundary = i == 0 || is_url_prefix_boundary(bytes[i - 1]);
        if at_boundary {
            if let Some(after_scheme) = match_url_scheme_len(rest) {
                let end = rest.find(is_url_boundary).map_or(input.len(), |off| i + off);
                let token = &input[i..end];
                if let Ok(parsed) = reqwest::Url::parse(token) {
                    out.push_str(&redact_url_for_error(&parsed));
                } else {
                    // Fallback for malformed URL tokens: keep scheme://host segment only.
                    let host_part = &token[after_scheme..];
                    let without_query_or_frag =
                        host_part.split(['?', '#']).next().unwrap_or(host_part);
                    let authority = without_query_or_frag
                        .split(['/', '\\'])
                        .next()
                        .unwrap_or(without_query_or_frag);
                    let host_clean = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
                    out.push_str(&token[..after_scheme]);
                    out.push_str(host_clean);
                }
                i = end;
                continue;
            }
        }
        let Some(ch) = rest.chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn is_secret_value_end(c: char) -> bool {
    c.is_whitespace() || matches!(c, '&' | ';' | '"' | '\'' | ')' | ']' | ',' | '#')
}

fn find_non_bearer_auth_end(input: &str, val_start: usize, opened_quote: Option<u8>) -> usize {
    let rest = &input[val_start..];
    if let Some(q) = opened_quote.map(char::from) {
        return rest
            .find(|c: char| c == q || c == '\r' || c == '\n')
            .map_or(input.len(), |off| val_start + off);
    }
    let bytes = rest.as_bytes();
    if bytes.first().is_some_and(|b| matches!(b, b'"' | b'\'')) {
        let q = char::from(bytes[0]);
        return rest[1..]
            .find(|c: char| c == q || c == '\r' || c == '\n')
            .map_or(input.len(), |off| val_start + 1 + off + 1);
    }
    let first_end = rest.find(is_secret_value_end).unwrap_or(rest.len());
    let after_first = &rest[first_end..];
    let ws_len = after_first
        .bytes()
        .take_while(|b| matches!(b, b' ' | b'\t'))
        .count();
    if ws_len == 0 {
        return val_start + first_end;
    }
    let after_ws = &after_first[ws_len..];
    if after_ws.is_empty()
        || after_ws
            .chars()
            .next()
            .is_some_and(|c| matches!(c, '\r' | '\n' | '&' | ';' | '"' | '\'' | ')' | ']' | '}' | ',' | '#'))
    {
        return val_start + first_end;
    }
    let second_end = after_ws.find(is_secret_value_end).unwrap_or(after_ws.len());
    let second_tok = &after_ws[..second_end];
    if second_tok.contains('=') {
        // Structured Authorization headers such as Digest or AWS4-HMAC-SHA256 carry
        // comma-separated key=value parameters (possibly quoted) through end of header/line.
        let mut in_quote: Option<char> = None;
        for (off, ch) in after_ws.char_indices() {
            if let Some(q) = in_quote {
                if ch == q {
                    in_quote = None;
                } else if ch == '\r' || ch == '\n' {
                    return val_start + first_end + ws_len + off;
                }
                continue;
            }
            if ch == '"' || ch == '\'' {
                in_quote = Some(ch);
            } else if matches!(ch, '\r' | '\n' | ';' | ')' | ']' | '}') {
                return val_start + first_end + ws_len + off;
            }
        }
        return input.len();
    }
    val_start + first_end + ws_len + second_end
}

pub(crate) fn redact_secret_tokens(input: &str) -> String {
    const SECRET_KEYS: &[&str] = &[
        "authorization",
        "access_token",
        "refresh_token",
        "client_secret",
        "session_id",
        "set-cookie",
        "x-api-key",
        "x_api_key",
        "id_token",
        "password",
        "signature",
        "api_key",
        "api-key",
        "apikey",
        "passwd",
        "secret",
        "cookie",
        "session",
        "token",
        "auth",
        "pwd",
        "sig",
        "key",
    ];
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let rest = &input[i..];
        let rest_bytes = rest.as_bytes();
        let at_boundary = i == 0 || is_kv_delimiter(bytes[i - 1]);

        if at_boundary
            && rest_bytes.len() > 7
            && rest_bytes[..6].eq_ignore_ascii_case(b"bearer")
            && matches!(rest_bytes[6], b' ' | b'\t')
        {
            out.push_str(&rest[..7]);
            let mut val_start = i + 7;
            while val_start < bytes.len() && matches!(bytes[val_start], b' ' | b'\t') {
                val_start += 1;
            }
            let val_end = input[val_start..]
                .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ']' | ',' | ';'))
                .map_or(input.len(), |off| val_start + off);
            out.push_str("<redacted>");
            i = val_end;
            continue;
        }

        if at_boundary {
            let mut matched_key: Option<(&str, usize)> = None;
            for key in SECRET_KEYS {
                if rest_bytes.len() > key.len()
                    && rest_bytes[..key.len()].eq_ignore_ascii_case(key.as_bytes())
                {
                    let after_key = &rest[key.len()..];
                    if after_key.starts_with('=') {
                        matched_key = Some((key, key.len() + 1));
                        break;
                    } else if let Some(after_colon) = after_key.strip_prefix(':') {
                        let ws_len = after_colon
                            .bytes()
                            .take_while(|b| matches!(b, b' ' | b'\t'))
                            .count();
                        matched_key = Some((key, key.len() + 1 + ws_len));
                        break;
                    }
                }
            }
            if let Some((key_name, prefix_len)) = matched_key {
                let val_start = i + prefix_len;
                let prefix = &input[i..val_start];
                out.push_str(prefix);
                let val_rest = &input[val_start..];
                let val_bytes = val_rest.as_bytes();
                if val_bytes.len() > 7
                    && val_bytes[..6].eq_ignore_ascii_case(b"bearer")
                    && matches!(val_bytes[6], b' ' | b'\t')
                {
                    out.push_str(&val_rest[..7]);
                    let mut tok_start = val_start + 7;
                    while tok_start < bytes.len() && matches!(bytes[tok_start], b' ' | b'\t') {
                        tok_start += 1;
                    }
                    let tok_end = input[tok_start..]
                        .find(is_secret_value_end)
                        .map_or(input.len(), |off| tok_start + off);
                    out.push_str("<redacted>");
                    i = tok_end;
                } else if key_name == "authorization" {
                    let opened_quote = (i > 0 && matches!(bytes[i - 1], b'"' | b'\''))
                        .then(|| bytes[i - 1]);
                    let val_end = find_non_bearer_auth_end(input, val_start, opened_quote);
                    out.push_str("<redacted>");
                    i = val_end;
                } else {
                    let val_end = val_rest
                        .find(is_secret_value_end)
                        .map_or(input.len(), |off| val_start + off);
                    out.push_str("<redacted>");
                    i = val_end;
                }
                continue;
            }
        }

        let Some(ch) = rest.chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Sanitize an error message by removing URL credentials/query/fragment, redacting common
/// bearer/token/password parameters, stripping control characters, and bounding length on
/// UTF-8 character boundaries.
pub(crate) fn redact_transport_message(raw: &str, url: Option<&reqwest::Url>) -> String {
    let without_exact_url = match url {
        Some(u) => raw.replace(u.as_str(), &redact_url_for_error(u)),
        None => raw.to_string(),
    };
    let no_url_secrets = redact_url_substrings(&without_exact_url);
    let no_token_secrets = redact_secret_tokens(&no_url_secrets);
    let mut out = String::with_capacity(no_token_secrets.len().min(MAX_ERROR_MESSAGE_CHARS));
    for (count, ch) in no_token_secrets.chars().filter(|c| !c.is_control()).enumerate() {
        if count >= MAX_ERROR_MESSAGE_CHARS {
            out.push_str("...");
            break;
        }
        out.push(ch);
    }
    out
}

/// Validate that a parsed URL uses `http` or `https` and includes a host.
pub fn validate_http_url(url: &reqwest::Url) -> Result<(), BoundedReadError> {
    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        let safe_scheme: String = scheme
            .chars()
            .filter(|c| !c.is_control())
            .take(32)
            .collect();
        return Err(BoundedReadError::InvalidUrl(format!(
            "unsupported URL scheme '{safe_scheme}' (only http and https are allowed)"
        )));
    }
    if !url.has_host() {
        return Err(BoundedReadError::InvalidUrl(
            "URL must include a host".to_string(),
        ));
    }
    Ok(())
}

/// Parse and validate an upstream HTTP/HTTPS URL string without echoing raw secrets in errors.
pub fn validate_http_url_str(raw: &str) -> Result<reqwest::Url, BoundedReadError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return Err(BoundedReadError::InvalidUrl(
            "URL must be non-empty and free of control characters".to_string(),
        ));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| BoundedReadError::InvalidUrl("malformed URL".to_string()))?;
    validate_http_url(&parsed)?;
    Ok(parsed)
}

fn check_redirect_target(
    previous_urls: &[reqwest::Url],
    next_url: &reqwest::Url,
    max_hops: usize,
) -> Result<(), String> {
    if previous_urls.len() > max_hops {
        return Err(format!("too many redirects (limit {max_hops})"));
    }
    validate_http_url(next_url).map_err(|e| e.to_string())?;
    if previous_urls.iter().any(|u| u.scheme() == "https") && next_url.scheme() == "http" {
        return Err(format!(
            "refusing HTTPS-to-HTTP redirect downgrade to {}",
            redact_url_for_error(next_url)
        ));
    }
    Ok(())
}

/// Build a `reqwest::redirect::Policy` bounded to `max_hops.min(MAX_REDIRECT_HOPS)` that rejects
/// non-`http`/`https` targets and refuses `https` to `http` downgrades. Passing `0` disables
/// redirects completely.
pub fn bounded_redirect_policy(max_hops: usize) -> reqwest::redirect::Policy {
    let cap = max_hops.min(MAX_REDIRECT_HOPS);
    if cap == 0 {
        return reqwest::redirect::Policy::none();
    }
    reqwest::redirect::Policy::custom(move |attempt| {
        match check_redirect_target(attempt.previous(), attempt.url(), cap) {
            Ok(()) => attempt.follow(),
            Err(reason) => attempt.error(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                reason,
            )),
        }
    })
}

fn clamp_body_timeout(timeout: Duration) -> Result<Duration, BoundedReadError> {
    if timeout.is_zero() {
        return Err(BoundedReadError::TimedOut { timeout });
    }
    Ok(timeout.min(MAX_BODY_READ_TIMEOUT))
}

async fn read_bounded_vec_with_timeout(
    mut resp: reqwest::Response,
    max_bytes: usize,
    timeout: Duration,
) -> Result<Vec<u8>, BoundedReadError> {
    validate_http_url(resp.url())?;
    let effective_timeout = clamp_body_timeout(timeout)?;

    if let Some(content_len) = resp.content_length() {
        if content_len > max_bytes as u64 {
            return Err(BoundedReadError::TooLarge {
                limit: max_bytes,
                observed: content_len,
            });
        }
    }

    let initial_cap = resp
        .content_length()
        .map(|n| usize::try_from(n).unwrap_or(max_bytes).min(max_bytes).min(MAX_INITIAL_ALLOC_BYTES))
        .unwrap_or_else(|| (8 * 1024).min(max_bytes));
    let mut buf = Vec::with_capacity(initial_cap);

    let read_fut = async {
        while let Some(chunk) = resp.chunk().await.map_err(BoundedReadError::Transport)? {
            let next_len_u64 = (buf.len() as u64).saturating_add(chunk.len() as u64);
            if next_len_u64 > max_bytes as u64 {
                return Err(BoundedReadError::TooLarge {
                    limit: max_bytes,
                    observed: next_len_u64,
                });
            }
            if buf.try_reserve(chunk.len()).is_err() {
                return Err(BoundedReadError::TooLarge {
                    limit: max_bytes,
                    observed: next_len_u64,
                });
            }
            buf.extend_from_slice(&chunk);
        }
        Ok(buf)
    };

    match tokio::time::timeout(effective_timeout, read_fut).await {
        Ok(res) => res,
        Err(_) => Err(BoundedReadError::TimedOut {
            timeout: effective_timeout,
        }),
    }
}

/// Incrementally stream an upstream `reqwest::Response` body up to `max_bytes` using
/// [`DEFAULT_BODY_READ_TIMEOUT`].
///
/// 1. Validates that the response URL uses `http` or `https` with a host.
/// 2. Checks `resp.content_length()` upfront and immediately rejects if it
///    exceeds `max_bytes` without reading the body.
/// 3. Streams chunks via `resp.chunk().await`, aborting as soon as accumulated
///    bytes would exceed `max_bytes` (handles chunked transfer encoding and
///    missing/inaccurate `Content-Length` headers).
pub async fn read_bounded_bytes(
    resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Bytes, BoundedReadError> {
    read_bounded_bytes_with_timeout(resp, max_bytes, DEFAULT_BODY_READ_TIMEOUT).await
}

/// Incrementally stream an upstream `reqwest::Response` body up to `max_bytes` with a caller
/// deadline capped at [`MAX_BODY_READ_TIMEOUT`].
pub async fn read_bounded_bytes_with_timeout(
    resp: reqwest::Response,
    max_bytes: usize,
    timeout: Duration,
) -> Result<Bytes, BoundedReadError> {
    read_bounded_vec_with_timeout(resp, max_bytes, timeout)
        .await
        .map(Bytes::from)
}

/// Incrementally stream an upstream `reqwest::Response` body as UTF-8 text up
/// to `max_bytes` using [`DEFAULT_BODY_READ_TIMEOUT`].
pub async fn read_bounded_text(
    resp: reqwest::Response,
    max_bytes: usize,
) -> Result<String, BoundedReadError> {
    read_bounded_text_with_timeout(resp, max_bytes, DEFAULT_BODY_READ_TIMEOUT).await
}

/// Incrementally stream an upstream `reqwest::Response` body as UTF-8 text up
/// to `max_bytes` with a caller deadline capped at [`MAX_BODY_READ_TIMEOUT`].
pub async fn read_bounded_text_with_timeout(
    resp: reqwest::Response,
    max_bytes: usize,
    timeout: Duration,
) -> Result<String, BoundedReadError> {
    let buf = read_bounded_vec_with_timeout(resp, max_bytes, timeout).await?;
    String::from_utf8(buf).map_err(BoundedReadError::InvalidUtf8)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{header, StatusCode},
        response::Response,
        routing::get,
        Router,
    };
    use tokio::io::AsyncWriteExt;

    async fn spawn_test_router(app: Router) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (addr, handle)
    }

    #[tokio::test]
    async fn read_bounded_bytes_accepts_exact_and_smaller_payloads() {
        let app = Router::new()
            .route("/small", get(|| async { "hello world" }))
            .route("/exact", get(|| async { "a".repeat(128) }));
        let (addr, handle) = spawn_test_router(app).await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        let resp = client
            .get(format!("http://{addr}/small"))
            .send()
            .await
            .unwrap();
        let body = read_bounded_bytes(resp, 128).await.unwrap();
        assert_eq!(&body[..], b"hello world");

        let resp_exact = client
            .get(format!("http://{addr}/exact"))
            .send()
            .await
            .unwrap();
        let exact_body = read_bounded_bytes(resp_exact, 128).await.unwrap();
        assert_eq!(exact_body.len(), 128);

        handle.abort();
    }

    #[tokio::test]
    async fn read_bounded_bytes_rejects_oversized_content_length_upfront() {
        // Raw TCP server advertises Content-Length: 4096 but never sends a body;
        // upfront Content-Length check must reject immediately without waiting.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut req_buf = [0u8; 1024];
                let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut req_buf).await;
                let _ = sock
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 4096\r\nContent-Type: application/octet-stream\r\n\r\n",
                    )
                    .await;
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
        });

        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(2))
            .build()
            .unwrap();
        let resp = client.get(format!("http://{addr}/big")).send().await.unwrap();
        assert_eq!(resp.content_length(), Some(4096));

        let err = read_bounded_bytes(resp, 1024)
            .await
            .expect_err("oversized Content-Length must be rejected upfront");
        assert!(err.is_too_large());
        assert_eq!(err.status_code(), StatusCode::PAYLOAD_TOO_LARGE);
        assert!(matches!(
            err,
            BoundedReadError::TooLarge {
                limit: 1024,
                observed: 4096
            }
        ));

        server.abort();
    }

    #[tokio::test]
    async fn read_bounded_bytes_rejects_oversized_chunked_stream_without_content_length() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut req_buf = [0u8; 1024];
                let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut req_buf).await;
                let _ = sock
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/plain\r\n\r\n",
                    )
                    .await;
                // Send 3 chunks of 64 bytes each (192 bytes > 128 byte cap).
                let chunk_data = "x".repeat(64);
                let frame = format!("40\r\n{chunk_data}\r\n");
                for _ in 0..3 {
                    if sock.write_all(frame.as_bytes()).await.is_err() {
                        break;
                    }
                }
                let _ = sock.write_all(b"0\r\n\r\n").await;
            }
        });

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let resp = client
            .get(format!("http://{addr}/chunked"))
            .send()
            .await
            .unwrap();
        assert!(
            resp.content_length().is_none(),
            "chunked response must have no Content-Length"
        );

        let err = read_bounded_bytes(resp, 128)
            .await
            .expect_err("oversized chunked stream must be rejected mid-stream");
        assert!(err.is_too_large());
        assert_eq!(err.status_code(), StatusCode::PAYLOAD_TOO_LARGE);

        server.abort();
    }

    #[tokio::test]
    async fn read_bounded_text_handles_valid_and_invalid_utf8() {
        let app = Router::new()
            .route(
                "/utf8",
                get(|| async {
                    Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "text/xml; charset=utf-8")
                        .body(Body::from("<methodResponse/>"))
                        .unwrap()
                }),
            )
            .route(
                "/bad-utf8",
                get(|| async {
                    Response::builder()
                        .status(StatusCode::OK)
                        .body(Body::from(vec![0xff, 0xfe, 0xfd]))
                        .unwrap()
                }),
            );
        let (addr, handle) = spawn_test_router(app).await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        let resp_ok = client
            .get(format!("http://{addr}/utf8"))
            .send()
            .await
            .unwrap();
        let text = read_bounded_text(resp_ok, 1024).await.unwrap();
        assert_eq!(text, "<methodResponse/>");

        let resp_bad = client
            .get(format!("http://{addr}/bad-utf8"))
            .send()
            .await
            .unwrap();
        let err = read_bounded_text(resp_bad, 1024)
            .await
            .expect_err("invalid UTF-8 must error");
        assert!(matches!(err, BoundedReadError::InvalidUtf8(_)));
        assert_eq!(err.status_code(), StatusCode::BAD_GATEWAY);

        handle.abort();
    }

    #[tokio::test]
    async fn read_bounded_vec_does_not_overallocate_for_small_caps_without_content_length() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut req_buf = [0u8; 1024];
                let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut req_buf).await;
                let _ = sock
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/plain\r\n\r\n5\r\nhello\r\n0\r\n\r\n",
                    )
                    .await;
            }
        });

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let resp = client.get(format!("http://{addr}/tiny")).send().await.unwrap();
        assert!(resp.content_length().is_none());

        let vec = read_bounded_vec_with_timeout(resp, 64, DEFAULT_BODY_READ_TIMEOUT)
            .await
            .unwrap();
        assert_eq!(vec, b"hello");
        assert!(
            vec.capacity() <= 64,
            "capacity {} should not exceed small cap 64",
            vec.capacity()
        );

        server.abort();
    }

    #[tokio::test]
    async fn read_bounded_bytes_enforces_zero_byte_cap() {
        let app = Router::new()
            .route("/empty", get(|| async { "" }))
            .route("/one", get(|| async { "x" }));
        let (addr, handle) = spawn_test_router(app).await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        let empty = client
            .get(format!("http://{addr}/empty"))
            .send()
            .await
            .unwrap();
        assert!(read_bounded_bytes(empty, 0).await.unwrap().is_empty());

        let one = client
            .get(format!("http://{addr}/one"))
            .send()
            .await
            .unwrap();
        let err = read_bounded_bytes(one, 0)
            .await
            .expect_err("1 byte must exceed 0 byte cap");
        assert!(matches!(
            err,
            BoundedReadError::TooLarge {
                limit: 0,
                observed: 1
            }
        ));
        assert_eq!(err.status_code(), StatusCode::PAYLOAD_TOO_LARGE);

        handle.abort();
    }

    #[tokio::test]
    async fn read_bounded_bytes_with_timeout_rejects_stalled_stream_and_zero_timeout() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut sock, _)) = listener.accept().await {
                    let mut req_buf = [0u8; 1024];
                    let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut req_buf).await;
                    let _ = sock
                        .write_all(
                            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/plain\r\n\r\n1\r\na\r\n",
                        )
                        .await;
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                }
            }
        });

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let resp_zero = client
            .get(format!("http://{addr}/slow"))
            .send()
            .await
            .unwrap();
        let err_zero = read_bounded_bytes_with_timeout(resp_zero, 1024, Duration::ZERO)
            .await
            .expect_err("zero timeout must fail immediately");
        assert!(matches!(err_zero, BoundedReadError::TimedOut { .. }));
        assert_eq!(err_zero.status_code(), StatusCode::GATEWAY_TIMEOUT);

        let resp_slow = client
            .get(format!("http://{addr}/slow"))
            .send()
            .await
            .unwrap();
        let err_timeout =
            read_bounded_bytes_with_timeout(resp_slow, 1024, Duration::from_millis(80))
                .await
                .expect_err("stalled stream must time out");
        assert!(matches!(err_timeout, BoundedReadError::TimedOut { .. }));
        assert_eq!(err_timeout.status_code(), StatusCode::GATEWAY_TIMEOUT);

        assert_eq!(
            clamp_body_timeout(Duration::from_secs(99_999)).unwrap(),
            MAX_BODY_READ_TIMEOUT
        );

        server.abort();
    }

    #[test]
    fn validate_http_url_str_accepts_http_https_and_rejects_other_schemes() {
        assert!(validate_http_url_str("http://127.0.0.1:8080/health").is_ok());
        assert!(validate_http_url_str("https://example.org/api/v1?x=1").is_ok());

        for bad in [
            "",
            "   ",
            "file:///etc/passwd",
            "ftp://example.com/resource",
            "javascript:alert(1)",
            "data:text/plain,hello",
            "gopher://example.com/1",
            "https://example.com/bad\nheader",
            "not-a-url",
        ] {
            let err = validate_http_url_str(bad).expect_err(&format!("must reject {bad:?}"));
            assert!(matches!(err, BoundedReadError::InvalidUrl(_)));
            assert_eq!(err.status_code(), StatusCode::BAD_GATEWAY);
            assert!(!err.to_string().contains("/etc/passwd"));
        }

        let malformed_secret = validate_http_url_str("://host?api_key=SUPER_SECRET_123").unwrap_err();
        assert!(!malformed_secret.to_string().contains("SUPER_SECRET_123"));
    }

    #[test]
    fn redirect_target_checks_reject_downgrade_non_http_and_excess_hops() {
        let https_origin = reqwest::Url::parse("https://example.com/start").unwrap();
        let https_next = reqwest::Url::parse("https://cdn.example.com/file").unwrap();
        let http_next = reqwest::Url::parse("http://example.com/downgrade").unwrap();
        let file_next = reqwest::Url::parse("file:///etc/passwd").unwrap();

        assert!(check_redirect_target(std::slice::from_ref(&https_origin), &https_next, 3).is_ok());
        assert!(check_redirect_target(std::slice::from_ref(&https_origin), &http_next, 3)
            .unwrap_err()
            .contains("downgrade"));
        assert!(check_redirect_target(std::slice::from_ref(&https_origin), &file_next, 3)
            .unwrap_err()
            .contains("scheme"));
        assert!(check_redirect_target(
            &[https_origin.clone(), https_next.clone()],
            &https_next,
            1
        )
        .unwrap_err()
        .contains("too many redirects"));

        let downgrade_with_secret =
            reqwest::Url::parse("http://user:pw@example.com/d?token=TOP_SECRET").unwrap();
        let msg = check_redirect_target(&[https_origin], &downgrade_with_secret, 3).unwrap_err();
        assert!(!msg.contains("TOP_SECRET"));
        assert!(!msg.contains("user:pw"));
    }

    #[tokio::test]
    async fn bounded_redirect_policy_enforces_hop_limit_and_none_mode() {
        let app = Router::new()
            .route(
                "/hop0",
                get(|| async {
                    Response::builder()
                        .status(StatusCode::FOUND)
                        .header(header::LOCATION, "/hop1")
                        .body(Body::empty())
                        .unwrap()
                }),
            )
            .route(
                "/hop1",
                get(|| async {
                    Response::builder()
                        .status(StatusCode::FOUND)
                        .header(header::LOCATION, "/hop2")
                        .body(Body::empty())
                        .unwrap()
                }),
            )
            .route("/hop2", get(|| async { "reached" }));
        let (addr, handle) = spawn_test_router(app).await;

        let no_redir = reqwest::Client::builder()
            .no_proxy()
            .redirect(bounded_redirect_policy(0))
            .build()
            .unwrap();
        let resp0 = no_redir
            .get(format!("http://{addr}/hop0"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp0.status(), StatusCode::FOUND);

        let one_hop = reqwest::Client::builder()
            .no_proxy()
            .redirect(bounded_redirect_policy(1))
            .build()
            .unwrap();
        let err1 = one_hop
            .get(format!("http://{addr}/hop0"))
            .send()
            .await
            .expect_err("2-hop chain must fail with 1-hop policy");
        assert!(err1.is_redirect());

        let two_hops = reqwest::Client::builder()
            .no_proxy()
            .redirect(bounded_redirect_policy(2))
            .build()
            .unwrap();
        let resp2 = two_hops
            .get(format!("http://{addr}/hop0"))
            .send()
            .await
            .unwrap();
        assert_eq!(read_bounded_text(resp2, 64).await.unwrap(), "reached");

        handle.abort();
    }

    #[test]
    fn redact_transport_message_strips_url_secrets_tokens_and_control_chars() {
        let url =
            reqwest::Url::parse("https://alice:hunter2@api.example.org/v1/data?api_key=K123&token=T456#frag")
                .unwrap();
        let raw = format!(
            "error reading ({}): Authorization: Bearer eyJhbGciOi\nsecret=shhh password=pw123",
            url.as_str()
        );
        let clean = redact_transport_message(&raw, Some(&url));
        for leaked in ["alice", "hunter2", "K123", "T456", "frag", "eyJhbGciOi", "shhh", "pw123", "\n"] {
            assert!(!clean.contains(leaked), "leaked {leaked:?} in {clean:?}");
        }
        assert!(clean.contains("https://api.example.org/v1/data"));
        assert!(clean.contains("Bearer <redacted>"));

        let embedded = "proxy failed at https://u:p@internal.local:9000/x?access_token=TOK999";
        let clean_embedded = redact_transport_message(embedded, None);
        assert!(!clean_embedded.contains("u:p"));
        assert!(!clean_embedded.contains("TOK999"));
        assert!(clean_embedded.contains("https://internal.local:9000/x"));

        // Non-HTTP URLs and malformed URLs with '@' inside query/fragment/path must redact safely.
        let non_http = "db=postgres://admin:DB_PASS@db.internal/prod redis://:REDIS_PW@cache:6379/0";
        let clean_non_http = redact_transport_message(non_http, None);
        assert!(!clean_non_http.contains("DB_PASS"));
        assert!(!clean_non_http.contains("REDIS_PW"));
        assert!(clean_non_http.contains("postgres://db.internal/prod"));

        let malformed = "failed on https://user:PW@bad:99999/api/u@PATH_SECRET?token=a@QUERY_SECRET#frag@FRAG_SECRET";
        let clean_malformed = redact_transport_message(malformed, None);
        for leaked in ["user", "PW", "PATH_SECRET", "QUERY_SECRET", "FRAG_SECRET"] {
            assert!(!clean_malformed.contains(leaked), "leaked {leaked:?} in {clean_malformed:?}");
        }
        assert!(clean_malformed.contains("https://bad:99999"));

        // Non-Bearer Authorization headers and multi-space Bearer headers must redact credentials.
        let auth_cases = concat!(
            "Authorization: Basic dXNlcjpwYXNz | ",
            "Authorization: Token tok_abc123 | ",
            "Authorization: Bearer   multi_space_jwt\n",
            "Authorization: Digest username=\"alice\", realm=\"r\", response=\"digest_secret\"\n",
            "Authorization: AWS4-HMAC-SHA256 Credential=AKIA123/2026, Signature=aws_sig"
        );
        let clean_auth = redact_transport_message(auth_cases, None);
        for leaked in [
            "dXNlcjpwYXNz",
            "tok_abc123",
            "multi_space_jwt",
            "alice",
            "digest_secret",
            "AKIA123",
            "aws_sig",
        ] {
            assert!(!clean_auth.contains(leaked), "leaked {leaked:?} in {clean_auth:?}");
        }

        // Truncation respects multi-byte UTF-8 boundaries.
        let long_utf8 = "é".repeat(MAX_ERROR_MESSAGE_CHARS + 50);
        let truncated = redact_transport_message(&long_utf8, None);
        assert!(truncated.ends_with("..."));
        assert_eq!(truncated.chars().count(), MAX_ERROR_MESSAGE_CHARS + 3);
    }
}
