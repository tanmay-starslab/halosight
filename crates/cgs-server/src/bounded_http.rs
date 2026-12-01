//! Bounded streaming readers for upstream `reqwest::Response` bodies.
//!
//! Prevents unbounded memory allocation / OOM when an upstream HTTP server
//! returns an unexpectedly large response (either with a large `Content-Length`
//! header or via chunked transfer encoding without `Content-Length`).

use axum::http::StatusCode;
use bytes::Bytes;
use std::fmt;

/// Default maximum upstream payload for JSON/XML/TAP metadata responses (8 MiB).
pub const MAX_UPSTREAM_METADATA_BYTES: usize = 8 * 1024 * 1024;

/// Default maximum upstream payload for reverse-proxy / binary cutout responses (64 MiB).
pub const MAX_UPSTREAM_BINARY_BYTES: usize = 64 * 1024 * 1024;

/// Maximum upstream payload for 5-level `RGBA8` `256^3` multilevel volume responses
/// (`5 * 4 * 256^3 = 320 MiB`).
pub const MAX_UPSTREAM_MULTILEVEL_VOLUME_BYTES: usize = 320 * 1024 * 1024;

/// Maximum initial `Vec` pre-allocation from a declared `Content-Length` header.
/// Caps upfront allocation so a lying `Content-Length` on a short/aborted stream
/// cannot force an immediate multi-megabyte allocation.
const MAX_INITIAL_ALLOC_BYTES: usize = 256 * 1024;

/// Errors returned while reading a bounded upstream HTTP response body.
#[derive(Debug)]
pub enum BoundedReadError {
    /// Declared `Content-Length` or streamed body exceeded `limit` bytes.
    TooLarge { limit: usize, observed: u64 },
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
            Self::Transport(_) | Self::InvalidUtf8(_) => StatusCode::BAD_GATEWAY,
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
            Self::Transport(err) => write!(f, "{err}"),
            Self::InvalidUtf8(err) => write!(f, "upstream response was not valid UTF-8: {err}"),
        }
    }
}

impl std::error::Error for BoundedReadError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::TooLarge { .. } => None,
            Self::Transport(err) => Some(err),
            Self::InvalidUtf8(err) => Some(err),
        }
    }
}

async fn read_bounded_vec(
    mut resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, BoundedReadError> {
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
        .map(|n| (n as usize).min(max_bytes).min(MAX_INITIAL_ALLOC_BYTES))
        .unwrap_or_else(|| (8 * 1024).min(max_bytes));
    let mut buf = Vec::with_capacity(initial_cap);

    while let Some(chunk) = resp.chunk().await.map_err(BoundedReadError::Transport)? {
        let next_len_u64 = (buf.len() as u64).saturating_add(chunk.len() as u64);
        if next_len_u64 > max_bytes as u64 {
            return Err(BoundedReadError::TooLarge {
                limit: max_bytes,
                observed: next_len_u64,
            });
        }
        buf.extend_from_slice(&chunk);
    }

    Ok(buf)
}

/// Incrementally stream an upstream `reqwest::Response` body up to `max_bytes`.
///
/// 1. Checks `resp.content_length()` upfront and immediately rejects if it
///    exceeds `max_bytes` without reading the body.
/// 2. Streams chunks via `resp.chunk().await`, aborting as soon as accumulated
///    bytes would exceed `max_bytes` (handles chunked transfer encoding and
///    missing/inaccurate `Content-Length` headers).
pub async fn read_bounded_bytes(
    resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Bytes, BoundedReadError> {
    read_bounded_vec(resp, max_bytes).await.map(Bytes::from)
}

/// Incrementally stream an upstream `reqwest::Response` body as UTF-8 text up
/// to `max_bytes`.
pub async fn read_bounded_text(
    resp: reqwest::Response,
    max_bytes: usize,
) -> Result<String, BoundedReadError> {
    let buf = read_bounded_vec(resp, max_bytes).await?;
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

        let vec = read_bounded_vec(resp, 64).await.unwrap();
        assert_eq!(vec, b"hello");
        assert!(
            vec.capacity() <= 64,
            "capacity {} should not exceed small cap 64",
            vec.capacity()
        );

        server.abort();
    }
}
