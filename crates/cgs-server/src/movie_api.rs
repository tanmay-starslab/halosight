//! Offline movie sink for the Render Studio camera path (c5, features-vs-tools item 8).
//!
//! The UI renders each frame of a camera path at a fixed size in the 3D view and posts the PNG bytes here one frame at a
//! time, so a 4K sequence never has to fit in browser memory. `finish` encodes `movie.mp4` with ffmpeg when ffmpeg is on
//! PATH (H.264, yuv420p, CRF 18); without ffmpeg the PNG sequence on disk is the result.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axum::{
    body::Bytes,
    extract::Query,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

use crate::pyneb_toolkit_api::{run_bounded_command, BoundedCommandError};

/// One 3840x2160 RGBA PNG of a volume render is well under this.
pub const MAX_MOVIE_FRAME_BYTES: usize = 64 * 1024 * 1024;
/// 10 minutes at 60 fps.
pub const MAX_MOVIE_FRAMES: u32 = 36_000;
/// Disk budget per job, so a client cannot fill the disk.
pub const MAX_MOVIE_JOB_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const FFMPEG_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";

fn movie_root() -> PathBuf {
    std::env::temp_dir().join("halosight-movies")
}

fn job_bytes() -> &'static Mutex<HashMap<String, u64>> {
    static BYTES: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    BYTES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Job ids come from the client and become a directory name: 8 to 64 of `[A-Za-z0-9_-]` only.
pub fn valid_job_id(job: &str) -> bool {
    (8..=64).contains(&job.len()) && job.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn bad(status: StatusCode, msg: &str) -> Response {
    (status, Json(serde_json::json!({ "error": msg }))).into_response()
}

#[derive(Debug, Deserialize)]
pub struct FrameQuery {
    pub job: String,
    pub index: u32,
}

/// `POST /api/movie/frame?job=<id>&index=<n>` with the raw PNG bytes as the body.
pub async fn movie_frame_handler(Query(q): Query<FrameQuery>, body: Bytes) -> Response {
    if !valid_job_id(&q.job) {
        return bad(StatusCode::BAD_REQUEST, "Invalid job id");
    }
    if q.index >= MAX_MOVIE_FRAMES {
        return bad(StatusCode::BAD_REQUEST, "Too many frames");
    }
    if !body.starts_with(PNG_MAGIC) {
        return bad(StatusCode::BAD_REQUEST, "Frame is not a PNG");
    }
    {
        let mut map = job_bytes().lock().unwrap_or_else(|e| e.into_inner());
        let used = map.entry(q.job.clone()).or_insert(0);
        if *used + body.len() as u64 > MAX_MOVIE_JOB_BYTES {
            return bad(StatusCode::PAYLOAD_TOO_LARGE, "Movie exceeds the 16 GiB disk budget");
        }
        *used += body.len() as u64;
    }
    let dir = movie_root().join(&q.job);
    if let Err(e) = tokio::fs::create_dir_all(&dir).await {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, &format!("Cannot create {}: {e}", dir.display()));
    }
    let path = dir.join(format!("frame_{:05}.png", q.index));
    if let Err(e) = tokio::fs::write(&path, &body).await {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, &format!("Cannot write {}: {e}", path.display()));
    }
    Json(serde_json::json!({ "ok": true, "index": q.index })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct FinishRequest {
    pub job: String,
    pub fps: u32,
}

/// `POST /api/movie/finish` `{job, fps}`: counts the contiguous frames and encodes `movie.mp4` if ffmpeg is present.
pub async fn movie_finish_handler(Json(req): Json<FinishRequest>) -> Response {
    if !valid_job_id(&req.job) {
        return bad(StatusCode::BAD_REQUEST, "Invalid job id");
    }
    if !(1..=120).contains(&req.fps) {
        return bad(StatusCode::BAD_REQUEST, "fps must be 1 to 120");
    }
    job_bytes().lock().unwrap_or_else(|e| e.into_inner()).remove(&req.job);
    let dir = movie_root().join(&req.job);
    let mut frames = 0u32;
    while frames < MAX_MOVIE_FRAMES && dir.join(format!("frame_{frames:05}.png")).is_file() {
        frames += 1;
    }
    if frames == 0 {
        return bad(StatusCode::NOT_FOUND, "No frames for this job");
    }
    let mp4 = dir.join("movie.mp4");
    let fps = req.fps.to_string();
    let input = dir.join("frame_%05d.png");
    let args: Vec<std::ffi::OsString> = vec![
        "-y".into(),
        "-loglevel".into(),
        "error".into(),
        "-framerate".into(),
        fps.into(),
        "-i".into(),
        input.into_os_string(),
        "-c:v".into(),
        "libx264".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-crf".into(),
        "18".into(),
        // libx264 with yuv420p needs even dimensions
        "-vf".into(),
        "pad=ceil(iw/2)*2:ceil(ih/2)*2".into(),
        mp4.clone().into_os_string(),
    ];
    let (ffmpeg, error) = match run_bounded_command("ffmpeg", &args, FFMPEG_TIMEOUT, 0, 16 * 1024).await {
        Ok(out) if out.status.success() => (true, None),
        Ok(out) => (true, Some(String::from_utf8_lossy(&out.stderr).trim().to_string())),
        Err(BoundedCommandError::Spawn(e)) if e.kind() == std::io::ErrorKind::NotFound => (false, None),
        Err(BoundedCommandError::Timeout) => (true, Some("ffmpeg timed out".to_string())),
        Err(BoundedCommandError::Spawn(e)) | Err(BoundedCommandError::Io(e)) => (true, Some(e.to_string())),
    };
    Json(serde_json::json!({
        "dir": dir.display().to_string(),
        "frames": frames,
        "ffmpeg": ffmpeg,
        "mp4": error.is_none() && ffmpeg && mp4.is_file(),
        "error": error,
    }))
    .into_response()
}

#[derive(Debug, Deserialize)]
pub struct JobQuery {
    pub job: String,
}

/// `GET /api/movie/mp4?job=<id>`: the encoded movie as a download.
pub async fn movie_mp4_handler(Query(q): Query<JobQuery>) -> Response {
    if !valid_job_id(&q.job) {
        return bad(StatusCode::BAD_REQUEST, "Invalid job id");
    }
    // streamed in 64 KiB chunks: a long 4K movie can be gigabytes
    match tokio::fs::File::open(movie_root().join(&q.job).join("movie.mp4")).await {
        Ok(file) => (
            [
                (header::CONTENT_TYPE, "video/mp4".to_string()),
                (header::CONTENT_DISPOSITION, format!("attachment; filename=\"halosight-{}.mp4\"", q.job)),
            ],
            axum::body::Body::from_stream(tokio_util::io::ReaderStream::with_capacity(file, 64 * 1024)),
        )
            .into_response(),
        Err(_) => bad(StatusCode::NOT_FOUND, "No movie for this job"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request, routing::post, Router};
    use tower::ServiceExt;

    fn app() -> Router {
        Router::new()
            .route("/api/movie/frame", post(movie_frame_handler))
            .route("/api/movie/finish", post(movie_finish_handler))
    }

    #[test]
    fn job_ids_cannot_escape_the_movie_dir() {
        assert!(valid_job_id("abc12345"));
        assert!(valid_job_id("movie-2026_12-04"));
        assert!(!valid_job_id("short"));
        assert!(!valid_job_id("../../etc/passwd"));
        assert!(!valid_job_id("abc/defgh"));
        assert!(!valid_job_id(&"a".repeat(65)));
    }

    #[tokio::test]
    async fn frames_are_written_and_counted_with_or_without_ffmpeg() {
        let job = format!("movie-test-{}", std::process::id());
        let mut png = PNG_MAGIC.to_vec();
        png.extend_from_slice(b"not a decodable image");
        for i in 0..2 {
            let res = app()
                .oneshot(
                    Request::post(format!("/api/movie/frame?job={job}&index={i}"))
                        .body(Body::from(png.clone()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
        }
        let not_png = app()
            .oneshot(Request::post(format!("/api/movie/frame?job={job}&index=2")).body(Body::from("hello")).unwrap())
            .await
            .unwrap();
        assert_eq!(not_png.status(), StatusCode::BAD_REQUEST);
        let res = app()
            .oneshot(
                Request::post("/api/movie/finish")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(format!(r#"{{"job":"{job}","fps":30}}"#)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["frames"], 2);
        // The frames are not decodable, so no movie either way; an absent ffmpeg is reported, not an error.
        assert_eq!(v["mp4"], false);
        if v["ffmpeg"] == false {
            assert!(v["error"].is_null());
        } else {
            assert!(v["error"].is_string());
        }
        let _ = std::fs::remove_dir_all(movie_root().join(&job));
    }
}
