//! Offline movie sink for the Render Studio camera path (c5, features-vs-tools item 8).
//!
//! The UI renders each frame of a camera path at a fixed size in the 3D view and posts the PNG bytes here one frame at a
//! time, so a 4K sequence never has to fit in browser memory. `finish` encodes `movie.mp4` with ffmpeg when ffmpeg is on
//! PATH (H.264, yuv420p, CRF 18); without a movie it packs the frames into one `frames.zip` instead.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use axum::{
    body::Bytes,
    extract::Query,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use tokio::sync::Semaphore;

use crate::pyneb_toolkit_api::{run_bounded_command, BoundedCommandError};

/// One 3840x2160 RGBA PNG of a volume render is well under this.
pub const MAX_MOVIE_FRAME_BYTES: usize = 64 * 1024 * 1024;
/// 10 minutes at 60 fps.
pub const MAX_MOVIE_FRAMES: u32 = 36_000;
/// Disk budget per job, so a client cannot fill the disk.
pub const MAX_MOVIE_JOB_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const FFMPEG_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_CONCURRENT_FFMPEG: usize = 2;
const MOVIE_JOB_TTL: Duration = Duration::from_secs(2 * 60 * 60);
const MOVIE_SWEEP_INTERVAL: Duration = Duration::from_secs(60);
const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";

fn movie_root() -> PathBuf {
    #[cfg(unix)]
    let name = {
        // SAFETY: `libc::geteuid()` is always safe to call and has no preconditions.
        let uid = unsafe { libc::geteuid() };
        format!("halosight-movies-u{uid}")
    };
    #[cfg(not(unix))]
    let name = "halosight-movies".to_string();
    std::env::temp_dir().join(name)
}

#[derive(Default)]
struct JobState {
    frame_sizes: HashMap<u32, u64>,
    total_bytes: u64,
    last_active: Option<Instant>,
    finished: bool,
}

#[derive(Default)]
struct JobRegistry {
    jobs: HashMap<String, JobState>,
    last_sweep: Option<Instant>,
}

fn job_registry() -> &'static Mutex<JobRegistry> {
    static REGISTRY: OnceLock<Mutex<JobRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(JobRegistry::default()))
}

fn ffmpeg_semaphore() -> &'static Semaphore {
    static SEM: OnceLock<Semaphore> = OnceLock::new();
    SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_FFMPEG))
}

fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
        // SAFETY: `libc::geteuid()` is always safe to call and has no preconditions.
        let uid = unsafe { libc::geteuid() };
        match std::fs::symlink_metadata(dir) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || !meta.is_dir() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "Refusing symlink or non-directory movie path",
                    ));
                }
                if meta.uid() != uid {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "Movie directory is not owned by the current user",
                    ));
                }
                if (meta.permissions().mode() & 0o777) != 0o700 {
                    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
                }
                Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let mut builder = std::fs::DirBuilder::new();
                builder.mode(0o700);
                match builder.create(dir) {
                    Ok(()) => {
                        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
                        Ok(())
                    }
                    Err(create_err) if create_err.kind() == std::io::ErrorKind::AlreadyExists => {
                        let meta = std::fs::symlink_metadata(dir)?;
                        if meta.file_type().is_symlink() || !meta.is_dir() || meta.uid() != uid {
                            return Err(std::io::Error::new(
                                std::io::ErrorKind::PermissionDenied,
                                "Unsafe movie directory created concurrently",
                            ));
                        }
                        if (meta.permissions().mode() & 0o777) != 0o700 {
                            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
                        }
                        Ok(())
                    }
                    Err(create_err) => Err(create_err),
                }
            }
            Err(e) => Err(e),
        }
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir_all(dir)
    }
}

fn ensure_non_symlink_regular_file(path: &Path) -> std::io::Result<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Refusing symlink or non-regular movie file",
                ));
            }
            Ok(true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn reserve_frame_bytes(
    job_id: &str,
    index: u32,
    len: u64,
    max_job_bytes: u64,
) -> Result<Option<u64>, (StatusCode, &'static str)> {
    let mut reg = job_registry().lock().unwrap_or_else(|e| e.into_inner());
    let state = reg.jobs.entry(job_id.to_string()).or_default();
    if state.finished {
        return Err((
            StatusCode::CONFLICT,
            "Movie job already finished; start a new job",
        ));
    }
    let prev = state.frame_sizes.get(&index).copied();
    let base = state.total_bytes.saturating_sub(prev.unwrap_or(0));
    let Some(candidate) = base.checked_add(len) else {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "Movie exceeds the 16 GiB disk budget",
        ));
    };
    if candidate > max_job_bytes {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "Movie exceeds the 16 GiB disk budget",
        ));
    }
    state.frame_sizes.insert(index, len);
    state.total_bytes = candidate;
    state.last_active = Some(Instant::now());
    Ok(prev)
}

fn rollback_frame_bytes(job_id: &str, index: u32, expected_len: u64, prev: Option<u64>) {
    let mut reg = job_registry().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(state) = reg.jobs.get_mut(job_id) {
        if state.frame_sizes.get(&index).copied() == Some(expected_len) {
            match prev {
                Some(old_len) => {
                    state.frame_sizes.insert(index, old_len);
                }
                None => {
                    state.frame_sizes.remove(&index);
                }
            }
            state.total_bytes = state.frame_sizes.values().copied().sum();
        }
    }
}

fn mark_job_finished(job_id: &str) {
    let mut reg = job_registry().lock().unwrap_or_else(|e| e.into_inner());
    let state = reg.jobs.entry(job_id.to_string()).or_default();
    state.finished = true;
    state.last_active = Some(Instant::now());
}

fn remove_job_state(job_id: &str) -> bool {
    let mut reg = job_registry().lock().unwrap_or_else(|e| e.into_inner());
    reg.jobs.remove(job_id).is_some()
}

/// `registry` is the job table whose directories live under `root`.
fn evict_expired_jobs_sync(registry: &Mutex<JobRegistry>, root: &Path, ttl: Duration) -> Vec<String> {
    let now = Instant::now();
    let expired_keys: Vec<String> = {
        let mut reg = registry.lock().unwrap_or_else(|e| e.into_inner());
        let expired: Vec<String> = reg
            .jobs
            .iter()
            .filter_map(|(id, st)| {
                st.last_active
                    .filter(|t| now.saturating_duration_since(*t) >= ttl)
                    .map(|_| id.clone())
            })
            .collect();
        for id in &expired {
            reg.jobs.remove(id);
        }
        expired
    };

    let mut removed = Vec::new();
    for id in expired_keys {
        if valid_job_id(&id) {
            let dir = root.join(&id);
            if let Ok(meta) = std::fs::symlink_metadata(&dir) {
                if !meta.file_type().is_symlink() && meta.is_dir() && std::fs::remove_dir_all(&dir).is_ok() {
                    removed.push(id);
                }
            }
        }
    }

    // Also clean stale directories left on disk (e.g. from an earlier process) that are not tracked as active.
    if let Ok(entries) = std::fs::read_dir(root) {
        let active: std::collections::HashSet<String> = {
            let reg = registry.lock().unwrap_or_else(|e| e.into_inner());
            reg.jobs.keys().cloned().collect()
        };
        let sys_now = SystemTime::now();
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if !valid_job_id(name_str) || active.contains(name_str) {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_dir() {
                continue;
            }
            let Ok(modified) = meta.modified() else {
                continue;
            };
            if sys_now.duration_since(modified).unwrap_or_default() >= ttl
                && std::fs::remove_dir_all(&path).is_ok()
            {
                removed.push(name_str.to_string());
            }
        }
    }

    removed
}

fn maybe_schedule_ttl_sweep() {
    let should_sweep = {
        let mut reg = job_registry().lock().unwrap_or_else(|e| e.into_inner());
        let due = reg
            .last_sweep
            .is_none_or(|t| t.elapsed() >= MOVIE_SWEEP_INTERVAL);
        if due {
            reg.last_sweep = Some(Instant::now());
        }
        due
    };
    if should_sweep {
        let root = movie_root();
        tokio::task::spawn_blocking(move || {
            let _ = evict_expired_jobs_sync(job_registry(), &root, MOVIE_JOB_TTL);
        });
    }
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
    maybe_schedule_ttl_sweep();

    let body_len = body.len() as u64;
    let prev_len = match reserve_frame_bytes(&q.job, q.index, body_len, MAX_MOVIE_JOB_BYTES) {
        Ok(prev) => prev,
        Err((status, msg)) => return bad(status, msg),
    };

    let root = movie_root();
    let dir = root.join(&q.job);
    let dir_for_prep = dir.clone();
    let root_for_prep = root.clone();
    let prep = tokio::task::spawn_blocking(move || -> std::io::Result<()> {
        ensure_private_dir(&root_for_prep)?;
        ensure_private_dir(&dir_for_prep)?;
        let frame_path = dir_for_prep.join(format!("frame_{:05}.png", q.index));
        ensure_non_symlink_regular_file(&frame_path)?;
        Ok(())
    })
    .await;

    match prep {
        Ok(Ok(())) => {}
        Ok(Err(e)) => {
            rollback_frame_bytes(&q.job, q.index, body_len, prev_len);
            let status = if e.kind() == std::io::ErrorKind::PermissionDenied {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            let label = crate::api_helpers::sanitized_file_label(&dir);
            return bad(status, &format!("Cannot prepare movie job '{label}': {e}"));
        }
        Err(e) => {
            rollback_frame_bytes(&q.job, q.index, body_len, prev_len);
            return bad(StatusCode::INTERNAL_SERVER_ERROR, &format!("Task join error: {e}"));
        }
    }

    let path = dir.join(format!("frame_{:05}.png", q.index));
    if let Err(e) = tokio::fs::write(&path, &body).await {
        rollback_frame_bytes(&q.job, q.index, body_len, prev_len);
        let label = crate::api_helpers::sanitized_file_label(&path);
        return bad(StatusCode::INTERNAL_SERVER_ERROR, &format!("Cannot write movie frame '{label}': {e}"));
    }
    Json(serde_json::json!({ "ok": true, "index": q.index })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct FinishRequest {
    pub job: String,
    pub fps: u32,
}

/// `GET /api/movie/encoder`: whether a movie file can be made here, so the page can say so before a long render.
pub async fn movie_encoder_handler() -> Response {
    let found = run_bounded_command("ffmpeg", &["-version"], Duration::from_secs(10), 0, 0).await;
    Json(serde_json::json!({ "ffmpeg": found.is_ok_and(|out| out.status.success()) })).into_response()
}

/// All frames of a finished job in one archive; PNG does not compress further, so they are stored as they are.
fn zip_frames(dir: &Path, frames: u32) -> std::io::Result<()> {
    let part = dir.join("frames.zip.part");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&part)?);
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for i in 0..frames {
        let name = format!("frame_{i:05}.png");
        zip.start_file(&name, stored)?;
        std::io::copy(&mut std::fs::File::open(dir.join(&name))?, &mut zip)?;
    }
    zip.finish()?.sync_all()?;
    std::fs::rename(part, dir.join("frames.zip"))
}

/// `POST /api/movie/finish` `{job, fps}`: counts the contiguous frames and encodes `movie.mp4` if ffmpeg is present, else packs `frames.zip`.
pub async fn movie_finish_handler(Json(req): Json<FinishRequest>) -> Response {
    if !valid_job_id(&req.job) {
        return bad(StatusCode::BAD_REQUEST, "Invalid job id");
    }
    if !(1..=120).contains(&req.fps) {
        return bad(StatusCode::BAD_REQUEST, "fps must be 1 to 120");
    }
    let root = movie_root();
    let dir = root.join(&req.job);
    let dir_for_count = dir.clone();
    let root_for_count = root.clone();
    let count_res = tokio::task::spawn_blocking(move || -> std::io::Result<u32> {
        ensure_private_dir(&root_for_count)?;
        match std::fs::symlink_metadata(&dir_for_count) {
            Ok(meta) if !meta.file_type().is_symlink() && meta.is_dir() => {}
            Ok(_) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Unsafe movie job directory",
                ));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
            Err(e) => return Err(e),
        }
        let mut frames = 0u32;
        while frames < MAX_MOVIE_FRAMES {
            let p = dir_for_count.join(format!("frame_{frames:05}.png"));
            match std::fs::symlink_metadata(&p) {
                Ok(meta) if !meta.file_type().is_symlink() && meta.is_file() => frames += 1,
                _ => break,
            }
        }
        Ok(frames)
    })
    .await;

    let frames = match count_res {
        Ok(Ok(n)) => n,
        Ok(Err(e)) => {
            let status = if e.kind() == std::io::ErrorKind::PermissionDenied {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            return bad(status, &format!("Cannot inspect movie frames: {e}"));
        }
        Err(e) => return bad(StatusCode::INTERNAL_SERVER_ERROR, &format!("Task join error: {e}")),
    };
    if frames == 0 {
        return bad(StatusCode::NOT_FOUND, "No frames for this job");
    }
    // Lock job against further frame uploads once validated frames are committed for encoding.
    mark_job_finished(&req.job);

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
    let _ffmpeg_permit = match ffmpeg_semaphore().acquire().await {
        Ok(permit) => permit,
        Err(_) => return bad(StatusCode::SERVICE_UNAVAILABLE, "Movie encoder shutting down"),
    };
    let (ffmpeg, error) = match run_bounded_command("ffmpeg", &args, FFMPEG_TIMEOUT, 0, 16 * 1024).await {
        Ok(out) if out.status.success() => (true, None),
        Ok(out) => (true, Some(String::from_utf8_lossy(&out.stderr).trim().to_string())),
        Err(BoundedCommandError::Spawn(e)) if e.kind() == std::io::ErrorKind::NotFound => (false, None),
        Err(BoundedCommandError::Timeout) => (true, Some("ffmpeg timed out".to_string())),
        Err(BoundedCommandError::Spawn(e)) | Err(BoundedCommandError::Io(e)) => (true, Some(e.to_string())),
    };
    let has_mp4 = error.is_none()
        && ffmpeg
        && tokio::fs::symlink_metadata(&mp4)
            .await
            .is_ok_and(|m| !m.file_type().is_symlink() && m.is_file());
    if !has_mp4 {
        let packed = tokio::task::spawn_blocking(move || zip_frames(&dir, frames)).await;
        if let Err(e) = packed.map_err(std::io::Error::other).and_then(|r| r) {
            return bad(StatusCode::INTERNAL_SERVER_ERROR, &format!("Cannot pack the movie frames: {e}"));
        }
    }
    Json(serde_json::json!({
        "frames": frames,
        "ffmpeg": ffmpeg,
        "mp4": has_mp4,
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
    download_job_file(q, "movie.mp4", "video/mp4", "mp4").await
}

/// `GET /api/movie/frames?job=<id>`: the PNG frames as one ZIP, when there is no movie.
pub async fn movie_frames_handler(Query(q): Query<JobQuery>) -> Response {
    download_job_file(q, "frames.zip", "application/zip", "zip").await
}

async fn download_job_file(q: JobQuery, file_name: &str, content_type: &'static str, ext: &str) -> Response {
    if !valid_job_id(&q.job) {
        return bad(StatusCode::BAD_REQUEST, "Invalid job id");
    }
    let root = movie_root();
    let dir = root.join(&q.job);
    let path = dir.join(file_name);
    let served = path.clone();
    let check = tokio::task::spawn_blocking(move || -> std::io::Result<bool> {
        ensure_private_dir(&root)?;
        match std::fs::symlink_metadata(&dir) {
            Ok(meta) if !meta.file_type().is_symlink() && meta.is_dir() => {}
            Ok(_) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Unsafe movie job directory",
                ));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(e),
        }
        ensure_non_symlink_regular_file(&path)
    })
    .await;

    match check {
        Ok(Ok(true)) => {}
        Ok(Ok(false)) => return bad(StatusCode::NOT_FOUND, "No movie for this job"),
        Ok(Err(e)) => {
            let status = if e.kind() == std::io::ErrorKind::PermissionDenied {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            return bad(status, &format!("Cannot access movie: {e}"));
        }
        Err(e) => return bad(StatusCode::INTERNAL_SERVER_ERROR, &format!("Task join error: {e}")),
    }

    // streamed in 64 KiB chunks: a long 4K movie can be gigabytes
    match tokio::fs::File::open(served).await {
        Ok(file) => (
            [
                (header::CONTENT_TYPE, content_type.to_string()),
                (header::CONTENT_DISPOSITION, format!("attachment; filename=\"halosight-{}.{ext}\"", q.job)),
            ],
            axum::body::Body::from_stream(tokio_util::io::ReaderStream::with_capacity(file, 64 * 1024)),
        )
            .into_response(),
        Err(_) => bad(StatusCode::NOT_FOUND, "No movie for this job"),
    }
}

/// `DELETE /api/movie/job?job=<id>`: remove temporary PNG frames and encoded MP4 for a job.
pub async fn movie_delete_handler(Query(q): Query<JobQuery>) -> Response {
    if !valid_job_id(&q.job) {
        return bad(StatusCode::BAD_REQUEST, "Invalid job id");
    }
    let had_state = remove_job_state(&q.job);
    let root = movie_root();
    let dir = root.join(&q.job);
    let res = tokio::task::spawn_blocking(move || -> std::io::Result<bool> {
        ensure_private_dir(&root)?;
        match std::fs::symlink_metadata(&dir) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || !meta.is_dir() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "Refusing symlink or non-directory movie job path",
                    ));
                }
                std::fs::remove_dir_all(&dir)?;
                Ok(true)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e),
        }
    })
    .await;

    match res {
        Ok(Ok(removed_disk)) => {
            Json(serde_json::json!({ "ok": true, "deleted": had_state || removed_disk })).into_response()
        }
        Ok(Err(e)) => {
            let status = if e.kind() == std::io::ErrorKind::PermissionDenied {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            bad(status, &format!("Cannot delete movie job: {e}"))
        }
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, &format!("Task join error: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::Request,
        routing::{delete, get, post},
        Router,
    };
    use tower::ServiceExt;

    fn app() -> Router {
        Router::new()
            .route("/api/movie/frame", post(movie_frame_handler))
            .route("/api/movie/finish", post(movie_finish_handler))
            .route("/api/movie/mp4", get(movie_mp4_handler))
            .route("/api/movie/frames", get(movie_frames_handler))
            .route("/api/movie/encoder", get(movie_encoder_handler))
            .route("/api/movie/job", delete(movie_delete_handler))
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

    #[test]
    fn movie_root_is_uid_scoped_and_private() {
        let root = movie_root();
        ensure_private_dir(&root).expect("movie_root must be creatable");
        #[cfg(unix)]
        {
            use std::os::unix::fs::{MetadataExt, PermissionsExt};
            let uid = unsafe { libc::geteuid() };
            let name = root.file_name().unwrap().to_str().unwrap();
            assert_eq!(name, format!("halosight-movies-u{uid}"));
            let meta = std::fs::symlink_metadata(&root).unwrap();
            assert!(!meta.file_type().is_symlink());
            assert_eq!(meta.uid(), uid);
            assert_eq!(meta.permissions().mode() & 0o777, 0o700);
        }
    }

    #[test]
    fn reserve_frame_bytes_enforces_budget_and_handles_overwrites_and_finish_lock() {
        let job = format!("budget-test-{}", std::process::id());
        // Overwriting the same frame index replaces rather than double-counting.
        assert_eq!(reserve_frame_bytes(&job, 0, 600, 1000).unwrap(), None);
        assert_eq!(reserve_frame_bytes(&job, 0, 600, 1000).unwrap(), Some(600));
        // Second frame within 1000-byte limit succeeds; third frame overflows with 413.
        assert_eq!(reserve_frame_bytes(&job, 1, 350, 1000).unwrap(), None);
        let err = reserve_frame_bytes(&job, 2, 100, 1000).unwrap_err();
        assert_eq!(err.0, StatusCode::PAYLOAD_TOO_LARGE);

        // Rollback restores previous usage cleanly.
        let prev = reserve_frame_bytes(&job, 1, 400, 1000).unwrap();
        rollback_frame_bytes(&job, 1, 400, prev);
        assert_eq!(reserve_frame_bytes(&job, 2, 50, 1000).unwrap(), None);

        // Finishing locks the job so callers cannot reuse the job ID past the budget.
        mark_job_finished(&job);
        let conflict = reserve_frame_bytes(&job, 3, 10, 1000).unwrap_err();
        assert_eq!(conflict.0, StatusCode::CONFLICT);
        assert!(remove_job_state(&job));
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

        // Either way the frames come back as one archive.
        let zip = app()
            .oneshot(Request::get(format!("/api/movie/frames?job={job}")).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(zip.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(zip.into_body(), 1 << 20).await.unwrap();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        assert_eq!(archive.len(), 2);
        let mut first = Vec::new();
        std::io::Read::read_to_end(&mut archive.by_name("frame_00000.png").unwrap(), &mut first).unwrap();
        assert_eq!(first, png);
        let encoder = app().oneshot(Request::get("/api/movie/encoder").body(Body::empty()).unwrap()).await.unwrap();
        let e: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(encoder.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(e["ffmpeg"], v["ffmpeg"], "the page is told before the render what finish will do");

        // Uploading after finish is rejected (409 Conflict) so job quota cannot be bypassed.
        let reuse = app()
            .oneshot(
                Request::post(format!("/api/movie/frame?job={job}&index=2"))
                    .body(Body::from(png))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(reuse.status(), StatusCode::CONFLICT);

        // Cleanup via DELETE /api/movie/job removes both disk dir and in-memory state.
        let del = app()
            .oneshot(Request::delete(format!("/api/movie/job?job={job}")).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(del.status(), StatusCode::OK);
        let del_json: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(del.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(del_json["deleted"], true);
        assert!(!movie_root().join(&job).exists());
    }

    #[tokio::test]
    async fn mp4_endpoint_streams_file_and_validates_inputs() {
        let job = format!("movie-mp4-{}", std::process::id());
        let dir = movie_root().join(&job);
        ensure_private_dir(&movie_root()).unwrap();
        ensure_private_dir(&dir).unwrap();

        // Missing movie.mp4 -> 404
        let missing = app()
            .oneshot(Request::get(format!("/api/movie/mp4?job={job}")).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        // Invalid job id -> 400
        let invalid = app()
            .oneshot(Request::get("/api/movie/mp4?job=../bad").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);

        // Present movie.mp4 -> 200 with streaming bytes and attachment header
        let payload = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom";
        std::fs::write(dir.join("movie.mp4"), payload).unwrap();
        let ok = app()
            .oneshot(Request::get(format!("/api/movie/mp4?job={job}")).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.headers().get(header::CONTENT_TYPE).unwrap(), "video/mp4");
        assert!(ok
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains(&format!("halosight-{job}.mp4")));
        let body = axum::body::to_bytes(ok.into_body(), 4096).await.unwrap();
        assert_eq!(body.as_ref(), payload);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn finish_and_frame_bounds_reject_invalid_fps_index_and_empty_jobs() {
        let job = format!("movie-bounds-{}", std::process::id());
        let mut png = PNG_MAGIC.to_vec();
        png.extend_from_slice(b"frame");

        // Index >= MAX_MOVIE_FRAMES -> 400
        let bad_idx = app()
            .oneshot(
                Request::post(format!("/api/movie/frame?job={job}&index={MAX_MOVIE_FRAMES}"))
                    .body(Body::from(png))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_idx.status(), StatusCode::BAD_REQUEST);

        // Invalid fps (0 or 121) -> 400
        for fps in [0, 121] {
            let bad_fps = app()
                .oneshot(
                    Request::post("/api/movie/finish")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(format!(r#"{{"job":"{job}","fps":{fps}}}"#)))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_fps.status(), StatusCode::BAD_REQUEST);
        }

        // Job with 0 frames -> 404
        let no_frames = app()
            .oneshot(
                Request::post("/api/movie/finish")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(format!(r#"{{"job":"{job}","fps":24}}"#)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(no_frames.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn ttl_eviction_removes_expired_jobs_from_registry_and_disk() {
        let job = format!("movie-ttl-{}", std::process::id());
        let test_root = std::env::temp_dir().join(format!("halosight-movies-ttl-test-{}", std::process::id()));
        ensure_private_dir(&test_root).unwrap();
        let dir = test_root.join(&job);
        ensure_private_dir(&dir).unwrap();
        std::fs::write(dir.join("frame_00000.png"), PNG_MAGIC).unwrap();
        assert_eq!(reserve_frame_bytes(&job, 0, 8, MAX_MOVIE_JOB_BYTES).unwrap(), None);
        // A job another test is still uploading to.
        let bystander = format!("movie-ttl-bystander-{}", std::process::id());
        assert_eq!(reserve_frame_bytes(&bystander, 0, 8, MAX_MOVIE_JOB_BYTES).unwrap(), None);

        // The process-wide registry also holds the jobs of tests running in parallel, so the
        // zero-TTL sweep runs on a private one holding the state `reserve_frame_bytes` made.
        let own = Mutex::new(JobRegistry::default());
        let state = job_registry().lock().unwrap().jobs.remove(&job).unwrap();
        own.lock().unwrap().jobs.insert(job.clone(), state);

        // Not expired yet: the job and its directory stay.
        assert!(evict_expired_jobs_sync(&own, &test_root, MOVIE_JOB_TTL).is_empty());
        assert!(dir.exists() && own.lock().unwrap().jobs.contains_key(&job));

        let removed = evict_expired_jobs_sync(&own, &test_root, Duration::ZERO);
        assert_eq!(removed, std::slice::from_ref(&job));
        assert!(!dir.exists());
        assert!(own.lock().unwrap().jobs.is_empty());
        assert!(remove_job_state(&bystander), "zero-TTL sweep evicted a job of another test");
        let _ = std::fs::remove_dir_all(&test_root);
    }
}
