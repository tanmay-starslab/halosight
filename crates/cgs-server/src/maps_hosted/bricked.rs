//! Maps from bricked packs (`cgs-bricked/1`): the real cells of objects too big for one in-memory
//! bundle. The map footprint decides which bricks are range-read (`cgs_core::bricked_map`), their
//! cells go through the same renderer as a bundle's, and the provenance says how much was read.

use super::*;
use crate::bricked_cells::{self, BrickedStats};
use cgs_core::bricked::BrickedPack;
use cgs_core::bricked_map::{MapFootprint, MapLoadError};
use std::collections::BTreeMap;

/// Tests only: a smaller view cap (0 = none). Tests that set it hold `tests::BRICKED_LOCK`.
#[cfg(test)]
pub(crate) static CAP_OVERRIDE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// A bricked pack that can serve maps.
#[derive(Clone)]
pub(crate) struct PackRef {
    pub base: String,
    pub pack: Arc<BrickedPack>,
    pub sha256: String,
}

impl PackRef {
    /// Bytes of the whole data file.
    pub fn bytes(&self) -> u64 {
        self.pack.meta.n_cells * self.pack.meta.record_bytes as u64
    }
    /// Cap on the brick bytes one map may hold (assembled cells plus the brick cache).
    pub fn view_cap_bytes() -> u64 {
        #[cfg(test)]
        {
            let o = CAP_OVERRIDE.load(SeqCst);
            if o > 0 {
                return o;
            }
        }
        max_inmem_bytes().min(bricked_cells::MAX_REQUEST_BYTES)
    }
    /// The cells of no brick: the metadata a request is validated and framed against.
    pub fn placeholder(&self) -> Result<Arc<LoadedSnapshot>, HostedErr> {
        let snapshot = self.pack.assemble_map(&BTreeMap::new()).map_err(|e| unusable(&e))?;
        let index = SpatialIndex::build(&snapshot);
        Ok(Arc::new(LoadedSnapshot { snapshot, index, source: format!("hf-bricked:{}", self.base), version: 0 }))
    }
}

fn unusable(e: &str) -> HostedErr {
    HostedErr::download_failed("", 502, "range_read", format!("The bricked real cells could not be read: {e}"))
}

/// The request was refused for a size or `not found` reason; look for a pack that can serve it
/// instead. `Err(first)` when none can, so the caller's original answer stands.
pub(crate) async fn fallback(state: &AppState, sel: &Selection, first: HostedErr) -> Result<PackRef, HostedErr> {
    if !matches!(first.code, "bundle_too_large_use_bricked" | "bundle_not_found") {
        return Err(first);
    }
    let urls = match candidate_urls(state, &sel.object_id, &sel.raw_id) {
        Ok(u) => u,
        Err(_) => return Err(first),
    };
    let prefix = hosted_raycast::allowed_hf_prefix(state).to_string();
    let mut seen: Vec<String> = Vec::new();
    let mut why: Option<&'static str> = None;
    for u in urls {
        let Some((base, _)) = u.rsplit_once('/') else { continue };
        if seen.iter().any(|b| b == base) || !base.starts_with(&prefix) {
            continue;
        }
        seen.push(base.to_string());
        match bricked_cells::load_pack_entry(base).await {
            Ok(Some(e)) => match e.pack.map_ready() {
                Ok(()) => return Ok(PackRef { base: base.to_string(), pack: e.pack, sha256: e.sha256 }),
                Err(MapLoadError::NeedsRepack) => why = Some("pack_without_map_index"),
                Err(_) => why = Some("pack_not_servable"),
            },
            Ok(None) => {}
            Err(e) => tracing::warn!("bricked pack at {base} unreadable: {e}"),
        }
    }
    let mut first = first;
    if let (Some(w), Some(d)) = (why, first.detail.as_object_mut()) {
        d.insert("bricked_pack".into(), json!(w));
    }
    Err(first)
}

pub(crate) fn load_err(object_id: &str, e: MapLoadError, bricks: usize, total: usize) -> HostedErr {
    match e {
        MapLoadError::TooLarge { bytes, cap, bricks } => HostedErr::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "bricked_view_too_large",
            format!("This view of {object_id} needs {} MiB of real cells, above the {} MiB limit; use a smaller field of view or depth", bytes.div_ceil(MIB), cap / MIB),
            json!({ "object_id": object_id, "bytes": bytes, "max_view_bytes": cap, "bricks": bricks, "bricks_total": total, "suggestion": "smaller_view" }),
        ),
        MapLoadError::Unsupported(what) => HostedErr::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "bricked_view_unsupported",
            format!("{what} maps are not available for {object_id}: its real cells are read in bricks"),
            json!({ "object_id": object_id, "what": what }),
        ),
        MapLoadError::BadFootprint(m) => HostedErr::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_fov", m.clone(), json!({ "reason": m })),
        MapLoadError::NeedsRepack | MapLoadError::Periodic | MapLoadError::Fetch(_) => {
            let _ = (bricks, total);
            unusable(&e.to_string())
        }
    }
}

/// Which bricks the view needs and how many bytes they are, before any download.
pub(crate) fn plan(pr: &PackRef, object_id: &str, fp: &MapFootprint) -> Result<(Vec<usize>, u64), HostedErr> {
    let total = pr.pack.dir.bricks.len();
    let ids = pr.pack.map_bricks(fp).map_err(|e| load_err(object_id, e, 0, total))?;
    let bytes: u64 = ids.iter().map(|&i| pr.pack.span(i).1 - pr.pack.span(i).0).sum();
    let cap = PackRef::view_cap_bytes();
    if bytes > cap {
        return Err(load_err(object_id, MapLoadError::TooLarge { bytes, cap, bricks: ids.len() }, ids.len(), total));
    }
    Ok((ids, bytes))
}

/// The cells of `ids`, range-read through the brick cache. `stages` follows it as the download.
pub(crate) async fn load(
    pr: &PackRef,
    sel: &Selection,
    ids: &[usize],
    bytes: u64,
    stages: Option<&Arc<Stages>>,
    cancel: Option<&AtomicBool>,
) -> Result<(Bundle, BrickedStats), HostedErr> {
    if let Some(s) = stages {
        s.begin(0);
        s.set_bytes(0, bytes);
    }
    if cancel.is_some_and(|c| c.load(SeqCst)) {
        return Err(HostedErr::new(StatusCode::CONFLICT, "cancelled", "cancelled", json!({})));
    }
    let st = Mutex::new(BrickedStats::default());
    let t0 = Instant::now();
    let fetched = bricked_cells::fetch_bricks(&pr.base, &pr.pack, ids, &st)
        .await
        .map_err(|e| HostedErr::download_failed(&sel.object_id, 502, "range_read", format!("The real cells of {} could not be read: {e}", sel.object_id)))?;
    let download_ms = t0.elapsed().as_millis() as u64;
    if let Some(s) = stages {
        s.set_bytes(bytes, bytes);
        s.finish(0);
        s.begin(1);
    }
    let t1 = Instant::now();
    let pack = pr.pack.clone();
    let got: BTreeMap<usize, Arc<Vec<u8>>> = fetched.into_iter().collect();
    let snapshot = tokio::task::spawn_blocking(move || pack.assemble_map(&got))
        .await
        .map_err(|e| unusable(&e.to_string()))?
        .map_err(|e| unusable(&e))?;
    let parse_ms = t1.elapsed().as_millis() as u64;
    if let Some(s) = stages {
        s.finish(1);
    }
    let index = SpatialIndex::build(&snapshot);
    let loaded = Arc::new(LoadedSnapshot { snapshot, index, source: format!("hf-bricked:{}", pr.base), version: 0 });
    let mut stats = st.into_inner().unwrap_or_else(|p| p.into_inner());
    stats.bricks_used = ids.len();
    stats.bricks_total = pr.pack.dir.bricks.len();
    stats.cells_loaded = loaded.snapshot.len();
    let info = Arc::new(Info { bytes: pr.bytes(), sha256: pr.sha256.clone(), n_cells: pr.pack.meta.n_cells });
    Ok((Bundle { loaded, info, cache_hit: stats.bytes_downloaded == 0, download_ms, parse_ms }, stats))
}

/// The `bricked` block of the provenance.
pub(crate) fn provenance_block(stats: &BrickedStats, bytes_in_view: u64) -> Value {
    json!({
        "bricks_used": stats.bricks_used,
        "bricks_total": stats.bricks_total,
        "bytes_in_view": bytes_in_view,
        "bytes_downloaded": stats.bytes_downloaded,
        "range_requests": stats.range_requests,
        "cells_loaded": stats.cells_loaded,
    })
}
