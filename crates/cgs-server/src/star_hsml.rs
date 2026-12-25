//! Deferred stellar 16-NN smoothing lengths for HDF5 bridge opens.
//!
//! The bridge's stellar kNN takes 20-22 s of a 36 s open on a 5.6M-star TNG50 cutout. Opens ask
//! the bridge to skip it (`--defer-star-hsml`), and this module runs the same scipy code later,
//! the first time something reads the loaded snapshot's `stars.hsml_kpc`. Gas-only work never
//! starts it.
//!
//! Readers that must call [`ensure`] first: star volumes (`local_viz` stars cubes and
//! `/api/volume/multilevel` with `stars_gri`), `stars_gri` panels in `/api/maps/panel-grid`, and
//! `/api/analysis/morphology` on the active snapshot.
//! This list comes from marking `StarParticles::hsml_kpc` `#[deprecated]` and compiling
//! cgs-server; repeat that check when a new star reader is added.

use crate::{AppState, LoadedSnapshot};
use axum::{http::StatusCode, response::IntoResponse, response::Response, Json};
use cgs_core::derived_cache::DerivedCacheKey;
use cgs_core::io::multifile::{
    store_deferred_star_hsml, DEFERRED_STAR_HSML_PLACEHOLDER_KPC,
};
use cgs_core::raycast::SpatialIndex;
use cgs_core::snapshot::GasSnapshot;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Temp `.npy` for the bridge's star coordinates; deleted on drop.
pub struct StarCoordsFile(PathBuf);

impl StarCoordsFile {
    pub fn new() -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        Self(std::env::temp_dir().join(format!(
            "cgs-star-coords-{}-{}.npy",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        )))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Default for StarCoordsFile {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for StarCoordsFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// A snapshot whose stars still hold the placeholder, identified by its hsml buffer.
pub struct Pending {
    coords: StarCoordsFile,
    num_stars: usize,
    hsml_ptr: usize,
    /// Snapshot-cache slot that keeps the filled values for later opens.
    cache_slot: Option<DerivedCacheKey>,
}

impl Pending {
    /// `Some` when the bridge deferred the kNN for `snap` (it wrote the coordinates file).
    pub fn for_snapshot(
        coords: StarCoordsFile,
        snap: &GasSnapshot,
        cache_slot: Option<DerivedCacheKey>,
    ) -> Option<Self> {
        let stars = snap.stars.as_ref().filter(|s| !s.is_empty())?;
        if !coords.path().is_file() || !all_placeholder(&stars.hsml_kpc) {
            return None;
        }
        Some(Self {
            coords,
            num_stars: stars.len(),
            hsml_ptr: stars.hsml_kpc.as_ptr() as usize,
            cache_slot,
        })
    }
}

fn all_placeholder(h: &[f32]) -> bool {
    h.iter().all(|&v| v == DEFERRED_STAR_HSML_PLACEHOLDER_KPC)
}

fn star_hsml_ptr(l: &LoadedSnapshot) -> Option<usize> {
    l.snapshot
        .stars
        .as_ref()
        .map(|s| s.hsml_kpc.as_ptr() as usize)
}

/// Still the snapshot `p` was deferred for, and still unfilled.
fn matches(l: &LoadedSnapshot, num_stars: usize, hsml_ptr: usize) -> bool {
    l.snapshot.stars.as_ref().is_some_and(|s| {
        s.len() == num_stars
            && s.hsml_kpc.as_ptr() as usize == hsml_ptr
            && all_placeholder(&s.hsml_kpc)
    })
}

#[derive(Default)]
pub struct DeferredStarHsml {
    armed: AtomicBool,
    pending: Mutex<Option<Pending>>,
    fill_lock: Mutex<()>,
    fills: AtomicU64,
}

impl DeferredStarHsml {
    /// Record the deferral for `snapshot` (`None` clears it) and publish it, both under the
    /// fill lock, so no fill ever sees the entry and the loaded snapshot out of step.
    pub fn publish(
        &self,
        state: &AppState,
        pending: Option<Pending>,
        snapshot: GasSnapshot,
        source: String,
    ) -> crate::SnapshotOpenResponse {
        let _no_fills = self.hold_fills();
        self.set(pending);
        state.load_snapshot_blocking(snapshot, source)
    }

    /// Replace the pending entry; it is the only way an entry is dropped unfilled.
    pub fn set(&self, pending: Option<Pending>) {
        let mut g = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        self.armed.store(pending.is_some(), Ordering::Release);
        *g = pending;
    }

    /// Number of deferred kNN runs so far (tests, perf counters).
    pub fn fills(&self) -> u64 {
        self.fills.load(Ordering::Relaxed)
    }

    fn clear_if(&self, hsml_ptr: usize) {
        let mut g = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if g.as_ref().is_some_and(|p| p.hsml_ptr == hsml_ptr) {
            *g = None;
            self.armed.store(false, Ordering::Release);
        }
    }

    /// Hold across a recenter so no fill sees the snapshot detached or under its new buffer
    /// before [`Self::rebind_after_recenter`] runs.
    pub fn hold_fills(&self) -> std::sync::MutexGuard<'_, ()> {
        self.fill_lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Recenter may replace the hsml buffer (clone path); point the pending entry at the new one.
    pub fn rebind_after_recenter(&self, state: &AppState, old_ptr: Option<usize>) {
        let Some(old) = old_ptr else { return };
        let mut g = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        let Some(p) = g.as_mut().filter(|p| p.hsml_ptr == old) else {
            return;
        };
        if let Some(cur) = state.loaded.read().ok().and_then(|l| l.clone()) {
            if let Some(ptr) = star_hsml_ptr(&cur) {
                if ptr != old && matches(&cur, p.num_stars, ptr) {
                    p.hsml_ptr = ptr;
                }
            }
        }
    }
}

/// Pointer used by [`DeferredStarHsml::rebind_after_recenter`].
pub fn loaded_star_ptr(l: &LoadedSnapshot) -> Option<usize> {
    star_hsml_ptr(l)
}

/// `l` is the snapshot the pending entry was made for, before or after a recenter clone,
/// and still unfilled.
fn is_pending(me: &DeferredStarHsml, l: &LoadedSnapshot) -> bool {
    let g = me.pending.lock().unwrap_or_else(|e| e.into_inner());
    g.as_ref().is_some_and(|p| {
        star_hsml_ptr(l) == Some(p.hsml_ptr)
            || l.snapshot
                .stars
                .as_ref()
                .is_some_and(|s| s.len() == p.num_stars && all_placeholder(&s.hsml_kpc))
    })
}

/// Fill the deferred star smoothing lengths of the loaded snapshot if it is still `version`
/// and still pending. Blocking; concurrent callers wait for one computation.
pub fn ensure_blocking(state: &AppState, version: u64) -> Result<(), String> {
    let me = &state.star_hsml;
    if !me.armed.load(Ordering::Acquire) {
        return Ok(());
    }
    let _single = me.fill_lock.lock().unwrap_or_else(|e| e.into_inner());
    let (coords, num_stars, hsml_ptr, cache_slot) = {
        let g = me.pending.lock().unwrap_or_else(|e| e.into_inner());
        match g.as_ref() {
            Some(p) => (
                p.coords.path().to_path_buf(),
                p.num_stars,
                p.hsml_ptr,
                p.cache_slot.clone(),
            ),
            None => return Ok(()),
        }
    };
    let Some(current) = state.loaded.read().ok().and_then(|g| g.clone()) else {
        return Ok(());
    };
    // A newer snapshot is loaded (the caller answers 409), or this one is not ours to fill.
    if current.version != version || !matches(&current, num_stars, hsml_ptr) {
        return Ok(());
    }
    drop(current);
    let bridge = crate::routes_simulation::locate_hdf5_bridge_script().ok_or_else(|| {
        "Could not locate scripts/hdf5_mmap_bridge.py; set CGS_HDF5_BRIDGE".to_string()
    })?;
    let hsml = crate::bridge_worker::compute_deferred_star_hsml_via_worker(
        &bridge, &coords, num_stars,
    )?;
    me.fills.fetch_add(1, Ordering::Relaxed);
    if let (Some(cache), Some(slot)) = (state.snap_cache.as_deref(), cache_slot.as_ref()) {
        // Best effort: a failed write only means the next open fills again.
        let _ = store_deferred_star_hsml(cache, slot, &hsml);
    }
    install(state, num_stars, hsml_ptr, &hsml)?;
    me.clear_if(hsml_ptr);
    Ok(())
}

/// Write `hsml` into the loaded snapshot in place when no request holds it; otherwise clone it
/// and swap. The snapshot version is kept: gas, its KD-tree and gas caches are unchanged.
fn install(
    state: &AppState,
    num_stars: usize,
    hsml_ptr: usize,
    hsml: &[f32],
) -> Result<(), String> {
    for _ in 0..50 {
        // a kept map points at the snapshot, which stops the write in place, and may show the old lengths
        state.kept_map.clear();
        let mut g = state.loaded.write().map_err(|_| "snapshot lock poisoned")?;
        let Some(cur) = g.as_mut() else { return Ok(()) };
        if !matches(cur, num_stars, hsml_ptr) {
            return Ok(());
        }
        if let Some(inner) = Arc::get_mut(cur) {
            if let Some(stars) = inner.snapshot.stars.as_mut() {
                stars.hsml_kpc.copy_from_slice(hsml);
            }
            return Ok(());
        }
        drop(g);
        std::thread::sleep(Duration::from_millis(100));
    }
    // Readers kept the snapshot busy for 5 s: clone, fill and swap (2x memory for a moment).
    let Some(cur) = state.loaded.read().ok().and_then(|g| g.clone()) else {
        return Ok(());
    };
    if !matches(&cur, num_stars, hsml_ptr) {
        return Ok(());
    }
    let mut snapshot = cur.snapshot.clone();
    if let Some(stars) = snapshot.stars.as_mut() {
        stars.hsml_kpc.copy_from_slice(hsml);
    }
    let index = SpatialIndex::build(&snapshot);
    let entry = Arc::new(LoadedSnapshot {
        snapshot,
        index,
        source: cur.source.clone(),
        version: cur.version,
    });
    let mut g = state.loaded.write().map_err(|_| "snapshot lock poisoned")?;
    if g.as_ref().is_some_and(|l| Arc::ptr_eq(l, &cur)) {
        *g = Some(entry);
        Ok(())
    } else {
        Err("The snapshot changed while star smoothing lengths were computed; retry.".into())
    }
}

/// Async wrapper for handlers that read star smoothing lengths. Returns the snapshot to use:
/// `loaded` itself unless it is the active snapshot and had to be filled. A snapshot without stars is refused:
/// the star layers would draw starlight made from its gas.
pub async fn ensure(
    state: &AppState,
    loaded: Arc<LoadedSnapshot>,
) -> Result<Arc<LoadedSnapshot>, Box<Response>> {
    crate::api_helpers::need_stars(&loaded.snapshot, 1).map_err(|e| Box::new(e.into_response()))?;
    let err = |code: StatusCode, msg: String| {
        Box::new((code, Json(serde_json::json!({ "error": msg }))).into_response())
    };
    let active = state
        .loaded
        .read()
        .ok()
        .and_then(|g| g.clone())
        .is_some_and(|l| Arc::ptr_eq(&l, &loaded));
    if !active {
        // A published snapshot replaced (re-open, recenter, fill swap) while this request ran
        // must not render its placeholders. Catalog-object and demo snapshots have version 0.
        let unfilled = loaded.version != 0
            && loaded
                .snapshot
                .stars
                .as_ref()
                .is_some_and(|s| !s.is_empty() && all_placeholder(&s.hsml_kpc));
        if unfilled {
            return Err(err(
                StatusCode::CONFLICT,
                "The snapshot changed; retry.".to_string(),
            ));
        }
        return Ok(loaded);
    }
    if !state.star_hsml.armed.load(Ordering::Acquire) || !is_pending(&state.star_hsml, &loaded) {
        return Ok(loaded);
    }
    let version = loaded.version;
    // Drop our reference so the fill can write in place.
    drop(loaded);
    let st = state.clone();
    let res = tokio::task::spawn_blocking(move || ensure_blocking(&st, version)).await;
    match res {
        Ok(Ok(())) => {}
        Ok(Err(msg)) => {
            return Err(err(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Star smoothing lengths failed: {msg}"),
            ))
        }
        Err(e) => {
            return Err(err(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Star smoothing-length worker failed: {e}"),
            ))
        }
    }
    match state.loaded.read().ok().and_then(|g| g.clone()) {
        Some(cur) if cur.version == version => Ok(cur),
        _ => Err(err(
            StatusCode::CONFLICT,
            "Another snapshot was opened; retry.".to_string(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    const N_STARS: usize = 600; // >= 17, so the bridge takes the scipy cKDTree branch

    /// Synthetic TNG cutout with stars and no `StellarHsml`, or `None` (skip) without h5py.
    fn fixture(dir: &Path) -> Option<PathBuf> {
        let out = dir.join("cutout_stars.hdf5");
        let script =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/tests/hdf5_fixture.py");
        let python = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into());
        let o = std::process::Command::new(&python)
            .arg(&script)
            .arg(&out)
            .arg("tng")
            .arg(N_STARS.to_string())
            .output();
        match o {
            Ok(o) if o.status.success() => Some(out),
            other => {
                assert!(
                    std::env::var_os("CGS_REQUIRE_H5").is_none(),
                    "CGS_REQUIRE_H5 is set but the HDF5 fixture could not be written: {other:?}"
                );
                eprintln!("skipping deferred star hsml test (needs {python} with numpy + h5py)");
                None
            }
        }
    }

    async fn call(
        app: &axum::Router,
        method: &str,
        uri: &str,
        body: Option<serde_json::Value>,
    ) -> (StatusCode, Vec<u8>) {
        let mut b = Request::builder().method(method).uri(uri);
        let body = match body {
            Some(v) => {
                b = b.header("content-type", "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let resp = app.clone().oneshot(b.body(body).unwrap()).await.unwrap();
        let status = resp.status();
        (
            status,
            resp.into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .to_vec(),
        )
    }

    /// Move the fixture's mtime forward so the next open misses the snapshot cache and defers.
    fn touch(path: &Path, step: u64) {
        let t = std::time::SystemTime::now() + Duration::from_secs(60 * step);
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(t)
            .unwrap();
    }

    fn hsml_bits(state: &AppState) -> Vec<u32> {
        let l = state.loaded.read().unwrap().clone().unwrap();
        l.snapshot
            .stars
            .as_ref()
            .unwrap()
            .hsml_kpc
            .iter()
            .map(|h| h.to_bits())
            .collect()
    }

    // The fill writes in place (no second copy of the snapshot), so a star map kept from before it is stale
    // although the snapshot is still the same one.
    #[tokio::test]
    async fn a_fill_stays_in_place_and_drops_the_kept_map() {
        let dir = crate::test_temp::unique_test_dir("star-hsml-kept");
        let state = AppState::new(dir.join("ui"), dir.join("cache"));
        let app = crate::build_router(state.clone());
        let mut snap = GasSnapshot::generate_synthetic_cgm(500, 7);
        let at = |k: f32| (0..N_STARS).map(|i| 20.0 * (k * i as f32).sin()).collect::<Vec<f32>>();
        snap.stars = Some(cgs_core::snapshot::StarParticles {
            x_kpc: at(1.0),
            y_kpc: at(2.0),
            z_kpc: at(3.0),
            hsml_kpc: vec![DEFERRED_STAR_HSML_PLACEHOLDER_KPC; N_STARS],
            mass_msun: vec![1e5; N_STARS],
            ..Default::default()
        });
        state.load_snapshot_blocking(snap, "stars".into());
        let loaded = || state.loaded.read().unwrap().clone().unwrap();
        let (before, stars) = (Arc::as_ptr(&loaded()), star_hsml_ptr(&loaded()).unwrap());

        let map = serde_json::json!({ "particle": "star", "field": "mass", "n_pix": 32, "half_extent_kpc": 30.0 });
        let (st, b) = call(&app, "POST", "/api/maps/jobs", Some(map)).await;
        assert_eq!(st, StatusCode::ACCEPTED, "{}", String::from_utf8_lossy(&b));
        let id = serde_json::from_slice::<serde_json::Value>(&b).unwrap()["id"].as_str().unwrap().to_string();
        while state.kept_map.get(&id).is_none() {
            let (_, b) = call(&app, "GET", &format!("/api/maps/jobs/{id}?result=false"), None).await;
            let j: serde_json::Value = serde_json::from_slice(&b).unwrap();
            assert!(!matches!(j["state"].as_str(), Some("failed" | "cancelled")), "{j}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }

        // the finished job is still listed: only the kept map may point at the snapshot
        install(&state, N_STARS, stars, &vec![2.5; N_STARS]).unwrap();
        assert!(state.kept_map.get(&id).is_none(), "the map shows the old smoothing lengths");
        assert_eq!(Arc::as_ptr(&loaded()), before, "the snapshot was copied");
        assert!(hsml_bits(&state).iter().all(|&b| b == 2.5f32.to_bits()));
    }

    #[tokio::test]
    async fn gas_work_never_fills_and_star_render_matches_eager_open() {
        let dir = std::env::temp_dir().join(format!("cgs-star-hsml-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let Some(path) = fixture(&dir) else { return };

        let state = AppState::new("ui/dist", dir.join("cache"));
        let app = crate::build_router(state.clone());
        let (st, body) = call(
            &app,
            "POST",
            "/api/simulation/open",
            Some(serde_json::json!({ "path": path.to_string_lossy() })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
        assert_eq!(state.star_hsml.fills(), 0);
        assert!(hsml_bits(&state)
            .iter()
            .all(|&b| b == DEFERRED_STAR_HSML_PLACEHOLDER_KPC.to_bits()));

        // Gas-only work does not run the stellar kNN.
        let (st, _) = call(&app, "GET", "/api/local-viz/gas/L0/nH.u8.gz?n=32", None).await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(
            &app,
            "GET",
            "/api/volume/multilevel?field=nH&resolution=32",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call(
            &app,
            "POST",
            "/api/maps/panel-grid",
            Some(serde_json::json!({ "panels": ["nH"], "resolution": 32 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(state.star_hsml.fills(), 0);

        // Recenter keeps the fill pending (and pointed at the recentered snapshot). Holding a
        // reader forces recenter's clone path, which gives the stars a new hsml buffer.
        let reader = state.loaded.read().unwrap().clone();
        let (st, _) = call(
            &app,
            "POST",
            "/api/simulation/recenter",
            Some(serde_json::json!({ "use": "all" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "recenter must succeed on the fixture");
        let after = state.loaded.read().unwrap().clone().unwrap();
        assert!(
            !Arc::ptr_eq(reader.as_ref().unwrap(), &after),
            "expected the clone path"
        );
        drop((reader, after));
        assert_eq!(state.star_hsml.fills(), 0);

        // The first star render fills once; later ones reuse it.
        let (st, stars_deferred) = call(
            &app,
            "GET",
            "/api/local-viz/stars/S0/gri.rgba.gz?n=32",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(state.star_hsml.fills(), 1);
        let (st, _) = call(
            &app,
            "GET",
            "/api/volume/multilevel?field=stars_gri&resolution=32",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(state.star_hsml.fills(), 1);

        // Eager baseline: same bridge, kNN at load time.
        let (eager, _) = cgs_core::load_hdf5_subvolume(&path, &Default::default()).unwrap();
        let eager_bits: Vec<u32> = eager
            .stars
            .as_ref()
            .unwrap()
            .hsml_kpc
            .iter()
            .map(|h| h.to_bits())
            .collect();
        assert_eq!(hsml_bits(&state), eager_bits);
        assert_eq!(eager_bits.len(), N_STARS);

        let eager_state = AppState::new("ui/dist", dir.join("cache-eager"));
        eager_state.load_snapshot_blocking(eager, path.to_string_lossy().into_owned());
        let eager_app = crate::build_router(eager_state);
        let rc = serde_json::json!({ "use": "all" });
        let (st, _) = call(&eager_app, "POST", "/api/simulation/recenter", Some(rc)).await;
        assert_eq!(st, StatusCode::OK);
        let (st, stars_eager) = call(
            &eager_app,
            "GET",
            "/api/local-viz/stars/S0/gri.rgba.gz?n=32",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            stars_deferred, stars_eager,
            "star cube differs from the eager open"
        );

        // The fill went into the snapshot cache: re-opening the same file comes back filled,
        // with nothing pending, and star renders run no second kNN.
        let (st, _) = call(
            &app,
            "POST",
            "/api/simulation/open",
            Some(serde_json::json!({ "path": path.to_string_lossy() })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(state.star_hsml.pending.lock().unwrap().is_none());
        assert_eq!(hsml_bits(&state), eager_bits);
        let (st, _) = call(
            &app,
            "GET",
            "/api/local-viz/stars/S0/gri.rgba.gz?n=32",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(state.star_hsml.fills(), 1);

        // Re-open race: the new entry is recorded while the old (filled) snapshot is still
        // loaded. A star request in that window must neither fill nor drop the entry.
        let coords = StarCoordsFile::new();
        touch(&path, 1);
        let (snap2, _, deferred2, slot2) =
            cgs_core::io::multifile::load_hdf5_subvolume_deferring_star_hsml(
                &path,
                &Default::default(),
                state.snap_cache.as_deref(),
                coords.path(),
            )
            .unwrap();
        assert!(deferred2);
        let npy = coords.path().to_path_buf();
        state
            .star_hsml
            .set(Some(Pending::for_snapshot(coords, &snap2, slot2).unwrap()));
        let (st, _) = call(
            &app,
            "GET",
            "/api/local-viz/stars/S1/gri.rgba.gz?n=32",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(state.star_hsml.fills(), 1);
        assert!(
            npy.is_file(),
            "a request for the old snapshot dropped the new entry"
        );
        state.load_snapshot_blocking(snap2, path.to_string_lossy().into_owned());

        // A stars_gri panel fills the new snapshot, through the clone-and-swap fallback
        // because a reader holds it.
        let reader = state.loaded.read().unwrap().clone();
        let (st, body) = call(
            &app,
            "POST",
            "/api/maps/panel-grid",
            Some(serde_json::json!({ "panels": ["stars_gri"], "resolution": 32 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
        assert_eq!(state.star_hsml.fills(), 2);
        let after = state.loaded.read().unwrap().clone().unwrap();
        assert!(
            !Arc::ptr_eq(reader.as_ref().unwrap(), &after),
            "expected clone-and-swap"
        );
        assert_eq!(hsml_bits(&state), eager_bits);
        assert!(!npy.exists(), "filled entry keeps its coordinates file");

        // The stale reader is told to retry instead of rendering placeholders.
        let stale = reader.unwrap();
        let resp = ensure(&state, stale)
            .await
            .err()
            .expect("stale unfilled snapshot");
        assert_eq!(resp.status(), StatusCode::CONFLICT);
        drop(after);

        // A plain open after a deferring one removes the entry and its file.
        touch(&path, 2);
        let (st, _) = call(
            &app,
            "POST",
            "/api/simulation/open",
            Some(serde_json::json!({ "path": path.to_string_lossy() })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let npy = state
            .star_hsml
            .pending
            .lock()
            .unwrap()
            .as_ref()
            .map(|p| p.coords.path().to_path_buf());
        let npy = npy.expect("re-open defers again");
        assert!(npy.is_file());
        let unfilled = state.loaded.read().unwrap().clone().unwrap();
        let (st, _) = call(
            &app,
            "POST",
            "/api/simulation/open",
            Some(serde_json::json!({ "path": "demo-cgm" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(!npy.exists());
        assert_eq!(state.star_hsml.fills(), 2);
        // A request still holding the replaced, unfilled snapshot answers 409 and fills nothing.
        let resp = ensure(&state, unfilled)
            .await
            .err()
            .expect("replaced unfilled snapshot");
        assert_eq!(resp.status(), StatusCode::CONFLICT);
        assert_eq!(state.star_hsml.fills(), 2);

        // Morphology of the active snapshot images its stars, so it fills too.
        touch(&path, 3);
        let (st, _) = call(
            &app,
            "POST",
            "/api/simulation/open",
            Some(serde_json::json!({ "path": path.to_string_lossy() })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, body) = call(
            &app,
            "POST",
            "/api/analysis/morphology",
            Some(serde_json::json!({})),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
        assert_eq!(state.star_hsml.fills(), 3);
        assert_eq!(hsml_bits(&state), eager_bits);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
