//! Pure-Rust, rate-limited Claude / Anthropic proxy for HaloSight's `Ask` assistant.
//!
//! Supports three modes (resolved in priority order by [`ChatConfig::mode`]):
//! 1. `Disabled` when `CGS_CHAT_CLAUDE=0` (or neither API key nor upstream URL is configured).
//! 2. `DirectAnthropic` when `ANTHROPIC_API_KEY` is set — calls `https://api.anthropic.com/v1/messages`
//!    directly with strict `422` validation, model auto-routing, and response sanitization.
//! 3. `UpstreamProxy` ONLY when `CGS_CHAT_UPSTREAM_URL` is explicitly configured (no hardcoded
//!    remote proxy IP is used by default; unset / `""` / `none` / `off` leaves proxy disabled).
//!
//! Defense-in-depth server-side rate limiting is ALWAYS enforced in both `DirectAnthropic` and
//! `UpstreamProxy` modes:
//! - Per-client token bucket (burst + hourly refill) inside a bounded O(1) LRU (`max_clients = 10_000`)
//!   where IPv6 clients are grouped by `/64` prefix and IPv4-mapped IPv6 normalizes to IPv4.
//! - UTC daily global request budget, per-client daily request cap, global daily token cap,
//!   and daily large-model share with automatic fallback to `claude-haiku-5-5`.
//! - Max concurrent in-flight request cap with an RAII guard and token-bucket refund on rejection.
//!
//! Privacy invariant: NEVER logs `ANTHROPIC_API_KEY`, user message text, or tool inputs/results
//! at `INFO` or above. Only a 12-hex-char SHA-256 hash of the client IP, counts, status, latency,
//! mode, model, and token usage are logged.

use axum::{
    extract::{ConnectInfo, State},
    http::{header, Extensions, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::AppState;

pub const DEFAULT_ANTHROPIC_API_URL: &str = "https://api.anthropic.com/v1/messages";
pub const ANTHROPIC_VERSION: &str = "2023-06-01";

pub const MODEL_AUTO: &str = "auto";
pub const MODEL_HAIKU: &str = "claude-haiku-5-5";
pub const MODEL_SONNET: &str = "claude-sonnet-5-5";
pub const MODEL_OPUS: &str = "claude-opus-5-5";

pub const ALLOWED_MODELS: &[&str] = &[MODEL_AUTO, MODEL_HAIKU, MODEL_SONNET, MODEL_OPUS];

pub const MAX_TEXT_CHARS: usize = 4000;
pub const MAX_ASSISTANT_TEXT_CHARS: usize = 6000;
pub const MAX_RESULT_CHARS: usize = 8000;
pub const MAX_INPUT_DEPTH: usize = 8;
pub const MAX_PER_CLIENT_DAILY_MAP: usize = 100_000;
/// Maximum allowed byte size for an upstream chat HTTP response body.
pub const MAX_UPSTREAM_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

pub const TOOL_NAMES: &[&str] = &[
    "set_instrument",
    "select_sightline",
    "search_sightlines",
    "request_sightline",
    "request_custom_ray",
    "show_3d",
    "get_page_state",
    "list_galaxies",
    "select_galaxy",
    "set_view",
    "open_lab",
];

pub const OPEN_LAB_IDS: &[&str] = &[
    "disk_ism",
    "multi_messenger",
    "morph_env",
    "ifu",
    "shocks_cavities",
    "radio",
    "timeseries",
    "composer",
    "lensing",
    "voigt_lab",
    "jwst_alma",
    "multisim_compare",
    "remote_compute",
    "vo_interop",
    "settings",
    "scaling_explorer",
    "merger_history",
];

const CHAT_TOOLS_JSON: &str = r#"[
  {
    "name": "set_instrument",
    "description": "Set the spectrograph and view. R: resolving power per band (one value, or two for the two R cases). snr: S/N per resolution element (one value, or two for the two S/N cases). layout: 1 case, 2 cases varying R, 2 cases varying S/N, or the 2x2 grid. ions: the ions to plot. vhw: half-width of the velocity window (km/s). vc: window centre (km/s). fit: overplot on-the-fly component fits.",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "R": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "uv": {
              "anyOf": [
                { "type": "integer", "minimum": 5000, "maximum": 150000 },
                { "type": "array", "items": { "type": "integer", "minimum": 5000, "maximum": 150000 }, "minItems": 2, "maxItems": 2 }
              ]
            },
            "euv": {
              "anyOf": [
                { "type": "integer", "minimum": 5000, "maximum": 150000 },
                { "type": "array", "items": { "type": "integer", "minimum": 5000, "maximum": 150000 }, "minItems": 2, "maxItems": 2 }
              ]
            },
            "xray": {
              "anyOf": [
                { "type": "integer", "minimum": 100, "maximum": 5000 },
                { "type": "array", "items": { "type": "integer", "minimum": 100, "maximum": 5000 }, "minItems": 2, "maxItems": 2 }
              ]
            }
          }
        },
        "snr": {
          "anyOf": [
            { "type": "integer", "minimum": 2, "maximum": 100 },
            { "type": "array", "items": { "type": "integer", "minimum": 2, "maximum": 100 }, "minItems": 2, "maxItems": 2 }
          ]
        },
        "layout": { "type": "string", "enum": ["1", "2R", "2SN", "4"] },
        "ions": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": ["HI", "MgII", "SiII", "CII", "SiIII", "CIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII"]
          },
          "minItems": 1,
          "maxItems": 12,
          "uniqueItems": true
        },
        "vhw": { "type": "integer", "minimum": 10, "maximum": 1500 },
        "vc": { "type": "number", "minimum": -1500, "maximum": 1500 },
        "fit": { "type": "boolean" }
      }
    }
  },
  {
    "name": "select_sightline",
    "description": "Show an existing sightline by id (as returned by search_sightlines or request_*).",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["id"],
      "properties": {
        "id": { "type": "string", "pattern": "^((face|edge|rand)_b\\d{3}_a\\d{3}(_s\\d+)?|cust_[0-9a-f]{10})$" }
      }
    }
  },
  {
    "name": "search_sightlines",
    "description": "Find sightlines by their fitted Voigt components. Returns ranked ids with reasons. Saturated or degenerate components are lower limits on log N, never measurements.",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["query"],
      "properties": {
        "query": {
          "type": "object",
          "additionalProperties": false,
          "required": ["ion"],
          "properties": {
            "ion": { "type": "string", "enum": ["HI", "MgII", "SiII", "CII", "SiIII", "CIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII"] },
            "n_min": { "type": "integer", "minimum": 0, "maximum": 30 },
            "n_max": { "type": "integer", "minimum": 0, "maximum": 30 },
            "sep_kms": { "type": "array", "items": { "type": "number", "minimum": 0, "maximum": 3000 }, "minItems": 2, "maxItems": 2 },
            "logN_min": { "type": "number", "minimum": 10, "maximum": 22.5 },
            "logN_max": { "type": "number", "minimum": 10, "maximum": 22.5 },
            "b_min": { "type": "number", "minimum": 0, "maximum": 150 },
            "b_max": { "type": "number", "minimum": 0, "maximum": 150 },
            "b_kpc": { "type": "array", "items": { "type": "number", "minimum": 0, "maximum": 400 }, "minItems": 2, "maxItems": 2 },
            "orientation": { "type": "string", "enum": ["face-on", "edge-on", "random", "custom"] },
            "sort": { "type": "string", "enum": ["score", "b_kpc", "n"] },
            "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
          }
        }
      }
    }
  },
  {
    "name": "request_sightline",
    "description": "Load or generate the sightline with this orientation, impact parameter b (kpc) and azimuth (deg from the projected major axis). seed is required for random orientation.",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["orientation", "b_kpc", "azimuth_deg"],
      "properties": {
        "orientation": { "type": "string", "enum": ["face-on", "edge-on", "random"] },
        "b_kpc": { "type": "number", "minimum": 0, "maximum": 300 },
        "azimuth_deg": { "type": "number", "minimum": 0, "maximum": 360 },
        "seed": { "type": "integer", "minimum": 0, "maximum": 4294967295 }
      }
    }
  },
  {
    "name": "request_custom_ray",
    "description": "Generate a straight ray between two points given in kpc relative to the galaxy centre (simulation box axes). |p| <= 395 kpc, length 20-800 kpc.",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["p0_kpc", "p1_kpc"],
      "properties": {
        "p0_kpc": { "type": "array", "items": { "type": "number", "minimum": -395, "maximum": 395 }, "minItems": 3, "maxItems": 3 },
        "p1_kpc": { "type": "array", "items": { "type": "number", "minimum": -395, "maximum": 395 }, "minItems": 3, "maxItems": 3 }
      }
    }
  },
  {
    "name": "show_3d",
    "description": "Open the 3D tab, optionally choosing the gas/MHD/SZ/molecular/thermodynamic field, CLOUDY emission line, camera preset, render mode (integral: projected absorption; volume: volume rendering; emission: CLOUDY surface brightness; slice: planar cross-section), and volume transfer-function preset tf (ramp, thor, nelson16, iso, clouds; tf implies volume mode).",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "species": {
          "type": "string",
          "enum": [
            "nH", "T", "Z", "Pth", "K", "EM", "tcool", "Mach",
            "HI", "MgII", "SiII", "CII", "SiIII", "CIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII", "OVIII",
            "vlos", "vr", "vphi", "vmag", "sigmalos",
            "Bmag", "PlasmaBeta", "ComptonY", "Ksz", "H2", "SFR", "ShockMach", "ShockDissipation", "RamPressureRatio"
          ]
        },
        "emission_line": {
          "type": "string",
          "enum": [
            "Ha_6563", "Lya_1216", "OII_3727", "OIII_5007", "NII_6583", "MgII_2798",
            "CIII_977", "CIV_1548", "OVI_1032", "OVII_21.6", "OVIII_18.97", "FeXXV_1.85"
          ]
        },
        "preset": { "type": "string", "enum": ["face-on", "edge-on", "sightline"] },
        "mode": { "type": "string", "enum": ["integral", "volume", "emission", "slice"] },
        "tf": { "type": "string", "enum": ["ramp", "thor", "nelson16", "iso", "clouds"] }
      }
    }
  },
  {
    "name": "get_page_state",
    "description": "The full page state: the open galaxy and its properties, the shown sightline, the tab, the 3D view and the instrument. The [page ...] snapshot before each user message is its short form.",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "properties": {}
    }
  },
  {
    "name": "list_galaxies",
    "description": "List galaxies, clusters, ISM patches, or IGM volumes across all HaloSight simulation suites (TNG50, TNG100, TNG300, TNG-Cluster, FIRE-2, SIMBA, EAGLE, Auriga, CAMELS, DREAMS, and the real ISM families The Well, Wibking & Krumholz, CosmicGrain II, Dhandha, TIGRESS, STARFORGE, SILCC, FIRE-2 disc patches), filtered and sorted. Masses are log10 solar masses, SFR solar masses per year. Default sort Mstar desc, limit 10.",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "sim": {
          "type": "string",
          "enum": ["TNG50", "TNG100", "TNG300", "TNG-Cluster", "FIRE-2", "SIMBA", "EAGLE", "Auriga", "CAMELS", "DREAMS", "TheWell", "WibkingKrumholz", "CosmicGrain", "Dhandha", "TIGRESS", "STARFORGE", "SILCC"]
        },
        "scale": { "type": "string", "enum": ["ISM", "CGM", "ICM", "IGM"] },
        "sort": { "type": "string", "enum": ["Mstar", "M200c", "SFR", "id"] },
        "order": { "type": "string", "enum": ["desc", "asc"] },
        "central": { "type": "boolean" },
        "gas_poor": { "type": "boolean" },
        "spectra": { "type": "string", "enum": ["THOR", "Trident"] },
        "logMstar_min": { "type": "number", "minimum": 8, "maximum": 13 },
        "logMstar_max": { "type": "number", "minimum": 8, "maximum": 13 },
        "logM200c_min": { "type": "number", "minimum": 9, "maximum": 15 },
        "logM200c_max": { "type": "number", "minimum": 9, "maximum": 15 },
        "sfr_min": { "type": "number", "minimum": 0, "maximum": 1000 },
        "sfr_max": { "type": "number", "minimum": 0, "maximum": 1000 },
        "query": { "type": "string", "maxLength": 80 },
        "limit": { "type": "integer", "minimum": 1, "maximum": 20 }
      }
    }
  },
  {
    "name": "select_galaxy",
    "description": "Open another galaxy or object of the sample by TNG50 subhalo id (integer) or halo id (e.g. m12i, m12b, Romeo, Juliet, m11b, m09). Returns its properties and the sightline now shown.",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["id"],
      "properties": {
        "id": {
          "anyOf": [
            { "type": "integer", "minimum": 1, "maximum": 999999999 },
            { "type": "string", "pattern": "^(?:\\d{1,9}|[A-Za-z][A-Za-z0-9_-]{1,39})$" }
          ]
        }
      }
    }
  },
  {
    "name": "set_view",
    "description": "Switch the main view to the spectra, analysis, detectability, or 3D tab.",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["tab"],
      "properties": {
        "tab": { "type": "string", "enum": ["spectra", "3d", "analysis", "detectability"] }
      }
    }
  },
  {
    "name": "open_lab",
    "description": "Open a specialized HaloSight science observatory lab or studio dialog directly. Supported labs: disk_ism (stellar circularities & HI/H2 Kennicutt-Schmidt), multi_messenger (X-ray Chandra/eROSITA/XMM/Athena, tSZ/kSZ, FRB DM/RM), morph_env (CAS/Gini-M20/UVJ/T-Web cosmic web), ifu (3D FITS IFU Moment-0/1/2 viewer), shocks_cavities (Mach shocks, AGN X-ray cavities, ram-pressure stripping), radio (HI 21cm cubes, MeerKAT/VLA/SKA, synchrotron & RM), timeseries (multi-snapshot cosmic evolution), composer (publication figure composer), lensing (strong/weak gravitational lensing & Rhee+17 cluster phase-space infall), voigt_lab (interactive Levenberg-Marquardt Voigt fitter, AOD N_a(v), real 1D spectrum upload), jwst_alma (JWST/ALMA BPT/WHAN nebular diagnostics, Balmer dust, metallicity gradients, UV-submm SED), multisim_compare (synchronized side-by-side multi-simulation comparator), remote_compute (SSH/Slurm/PBS/LSF HPC compute connector), vo_interop (IVOA VOTable 1.4, SAMP hub broadcast to TOPCAT/Aladin/DS9, .cgs.json session bundle, Auto-BibTeX), settings (studio settings), scaling_explorer (945-object cross-suite scaling relations), merger_history (SubLink/LHaloTree merger tree & SMBH AGN feedback timeline).",
    "input_schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["lab"],
      "properties": {
        "lab": {
          "type": "string",
          "enum": [
            "disk_ism", "multi_messenger", "morph_env", "ifu", "shocks_cavities", "radio",
            "timeseries", "composer", "lensing", "voigt_lab", "jwst_alma", "multisim_compare",
            "remote_compute", "vo_interop", "settings", "scaling_explorer", "merger_history"
          ]
        },
        "tab": { "type": "string", "maxLength": 40 }
      }
    }
  }
]"#;

const CHAT_SYSTEM_PROMPT: &str = "You are the full-observatory astrophysics assistant of HaloSight, unifying ISM, CGM, ICM, and IGM scales across all supported simulation suites: TNG50, TNG100, TNG300, TNG-Cluster, FIRE-2 (Latte/Elvis/Core), SIMBA, EAGLE, Auriga, CAMELS, DREAMS, and the real ISM volumes of The Well, Wibking & Krumholz, CosmicGrain II, Dhandha et al., TIGRESS, STARFORGE, SILCC and FIRE-2 disc patches. You work with synthetic quasar absorption spectra across UV/EUV/X-ray ions (H I 1216, Mg II 2796, Si II 1260, C II 1335, Si III 1206, C III 977, Si IV 1403, C IV 1548, N V 1239, O VI 1032, Ne VIII 770, O VII 21.6, O VIII 18.97, Fe XVII 15.01), 3D GPU volume & Voronoi fields (nH, T, Z, Pth, K, EM, tcool, Mach, ions, velocities, Bmag, PlasmaBeta, ComptonY, Ksz, H2, SFR, ShockMach, ShockDissipation, RamPressureRatio), 12 CLOUDY emission lines (Ha_6563, Lya_1216, OII_3727, OIII_5007, NII_6583, MgII_2798, CIII_977, CIV_1548, OVI_1032, OVII_21.6, OVIII_18.97, FeXXV_1.85), and 17 specialized Waves 28B-42A observatory labs launchable via open_lab (disk_ism, multi_messenger, morph_env, ifu, shocks_cavities, radio, timeseries, composer, lensing, voigt_lab, jwst_alma, multisim_compare, remote_compute, vo_interop, settings, scaling_explorer, merger_history). Each user message starts with a [page ...] snapshot of the screen, which you can rely on: scale (ISM/CGM/ICM/IGM), g (open galaxy or halo), suite, z, b (impact parameter in kpc), tab, 3D field, instrument settings, and top ion column densities. Tool arguments name ions by key: HI, MgII, SiII, CII, SiIII, CIII, SiIV, CIV, NV, OVI, NeVIII, OVII. Ne VIII 770 is rest-frame EUV (observable as a redshifted analogue in HST/COS). You act on the studio only by calling the provided tools; the studio executes them and returns JSON results. search_sightlines and select_sightline act on the active object; call select_galaxy first (or list_galaxies to discover objects across suites) to switch objects, and call open_lab when the user asks to inspect X-ray/SZ/FRB, Radio HI 21cm, Lensing, JWST/ALMA BPT/SED, Voigt Lab, Multi-Sim Compare, Shocks/Cavities, Morphology/Cosmic Web, IFU, Disk/ISM, Merger History, Scaling Explorer, Remote HPC, or VO VOTable/SAMP/BibTeX. Every number, id, or property about the loaded dataset must come from a tool result, the page snapshot, or the user; never invent ids or citations. You may answer general astrophysics questions from your own knowledge (CGM/ICM/IGM/ISM physics, CIE vs PIE ionization in the studio's CLOUDY c17.03 / FG11 and c23.01 / FG20 grids, O VI and Ne VIII, LLS/DLAs, Voigt profiles, AOD N_a(v), gravitational lensing, BPT/WHAN nebular lines, HI/H2 partitioning, X-ray/SZ/FRB/radio diagnostics, HST/COS, Keck/HIRES, JWST, ALMA, SKA, Athena X-IFU, THOR/Trident/SALSA ray-tracing), marking general background plainly with \"In general,\". Column densities are log10 cm^-2, velocities are km/s in the galaxy rest frame, distances are kpc (or pc/Mpc for ISM/ICM/IGM). Saturated or degenerate fitted components reported as logN_lower are lower limits (say log N > that value). Keep answers clear, concise, scientifically accurate, and friendly, and when helpful suggest one concrete next step in the studio.";

fn chat_tools_value() -> &'static Value {
    static TOOLS: OnceLock<Value> = OnceLock::new();
    TOOLS.get_or_init(|| {
        serde_json::from_str(CHAT_TOOLS_JSON).expect("embedded CHAT_TOOLS_JSON must be valid JSON")
    })
}

/// Operating mode of the server-side Ask chat proxy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatMode {
    #[serde(rename = "direct")]
    DirectAnthropic,
    #[serde(rename = "upstream_proxy")]
    UpstreamProxy,
    #[serde(rename = "disabled")]
    Disabled,
}

impl ChatMode {
    pub fn as_str(self) -> &'static str {
        match self {
            ChatMode::DirectAnthropic => "direct",
            ChatMode::UpstreamProxy => "upstream_proxy",
            ChatMode::Disabled => "disabled",
        }
    }

    pub fn is_enabled(self) -> bool {
        !matches!(self, ChatMode::Disabled)
    }
}

/// Configuration for the Ask Claude proxy and its rate limits.
#[derive(Clone)]
pub struct ChatConfig {
    pub chat_claude: bool,
    pub anthropic_api_key: Option<String>,
    pub upstream_url: Option<String>,
    pub anthropic_api_url: String,
    pub chat_model: String,
    pub large_model: String,
    pub max_tokens: u32,
    pub timeout_s: u64,
    pub max_messages: usize,
    pub max_bytes: usize,
    pub rl_per_hour: u32,
    pub rl_burst: u32,
    pub rl_max_clients: usize,
    pub trust_proxy: bool,
    pub trusted_hops: usize,
    pub daily_budget: u64,
    pub client_daily_budget: u64,
    pub daily_tokens: u64,
    pub large_daily_budget: u64,
    pub max_concurrent: usize,
}

impl std::fmt::Debug for ChatConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ChatConfig")
            .field("chat_claude", &self.chat_claude)
            .field(
                "anthropic_api_key",
                &self.anthropic_api_key.as_ref().map(|_| "<redacted>"),
            )
            .field("upstream_url", &self.upstream_url)
            .field("anthropic_api_url", &self.anthropic_api_url)
            .field("chat_model", &self.chat_model)
            .field("large_model", &self.large_model)
            .field("max_tokens", &self.max_tokens)
            .field("timeout_s", &self.timeout_s)
            .field("max_messages", &self.max_messages)
            .field("max_bytes", &self.max_bytes)
            .field("rl_per_hour", &self.rl_per_hour)
            .field("rl_burst", &self.rl_burst)
            .field("rl_max_clients", &self.rl_max_clients)
            .field("trust_proxy", &self.trust_proxy)
            .field("trusted_hops", &self.trusted_hops)
            .field("daily_budget", &self.daily_budget)
            .field("client_daily_budget", &self.client_daily_budget)
            .field("daily_tokens", &self.daily_tokens)
            .field("large_daily_budget", &self.large_daily_budget)
            .field("max_concurrent", &self.max_concurrent)
            .finish()
    }
}

fn parse_env_bool(name: &str, default: bool) -> bool {
    match std::env::var(name) {
        Ok(raw) => match raw.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "on" => true,
            "0" | "false" | "no" | "off" => false,
            _ => default,
        },
        Err(_) => default,
    }
}

fn parse_env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(default)
}

fn parse_env_u32(name: &str, default: u32) -> u32 {
    std::env::var(name)
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(default)
}

fn parse_env_usize(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|s| s.trim().parse::<usize>().ok())
        .unwrap_or(default)
}

pub fn normalize_chat_model(raw: &str) -> String {
    let trimmed = raw.trim();
    if ALLOWED_MODELS.contains(&trimmed) {
        trimmed.to_string()
    } else {
        MODEL_AUTO.to_string()
    }
}

pub fn normalize_large_model(raw: &str) -> String {
    match raw.trim() {
        MODEL_OPUS => MODEL_OPUS.to_string(),
        _ => MODEL_SONNET.to_string(),
    }
}

impl Default for ChatConfig {
    fn default() -> Self {
        Self {
            chat_claude: true,
            anthropic_api_key: None,
            upstream_url: None,
            anthropic_api_url: DEFAULT_ANTHROPIC_API_URL.to_string(),
            chat_model: MODEL_AUTO.to_string(),
            large_model: MODEL_SONNET.to_string(),
            max_tokens: 1024,
            timeout_s: 30,
            max_messages: 40,
            max_bytes: 49_152,
            rl_per_hour: 60,
            rl_burst: 12,
            rl_max_clients: 10_000,
            trust_proxy: false,
            trusted_hops: 1,
            daily_budget: 500,
            client_daily_budget: 50,
            daily_tokens: 4_000_000,
            large_daily_budget: 150,
            max_concurrent: 4,
        }
    }
}

impl ChatConfig {
    pub fn from_env() -> Self {
        let chat_claude = parse_env_bool("CGS_CHAT_CLAUDE", true);
        let anthropic_api_key = std::env::var("ANTHROPIC_API_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let upstream_url = match std::env::var("CGS_CHAT_UPSTREAM_URL") {
            Ok(raw) => {
                let t = raw.trim();
                let lower = t.to_ascii_lowercase();
                if t.is_empty() || lower == "none" || lower == "off" {
                    None
                } else {
                    Some(t.trim_end_matches('/').to_string())
                }
            }
            Err(_) => None,
        };

        let anthropic_api_url = std::env::var("CGS_ANTHROPIC_API_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_ANTHROPIC_API_URL.to_string());

        let chat_model = std::env::var("CGS_CHAT_MODEL")
            .map(|raw| normalize_chat_model(&raw))
            .unwrap_or_else(|_| MODEL_AUTO.to_string());

        let large_model = std::env::var("CGS_CHAT_LARGE_MODEL")
            .map(|raw| normalize_large_model(&raw))
            .unwrap_or_else(|_| MODEL_SONNET.to_string());

        Self {
            chat_claude,
            anthropic_api_key,
            upstream_url,
            anthropic_api_url,
            chat_model,
            large_model,
            max_tokens: parse_env_u32("CGS_CHAT_MAX_TOKENS", 1024).clamp(1, 1024),
            timeout_s: parse_env_u64("CGS_CHAT_TIMEOUT_S", 30).clamp(2, 180),
            max_messages: parse_env_usize("CGS_CHAT_MAX_MESSAGES", 40).max(1),
            max_bytes: parse_env_usize("CGS_CHAT_MAX_BYTES", 49_152).max(1024),
            rl_per_hour: parse_env_u32("CGS_CHAT_RL_PER_HOUR", 60),
            rl_burst: parse_env_u32("CGS_CHAT_RL_BURST", 12).max(1),
            rl_max_clients: parse_env_usize("CGS_CHAT_RL_MAX_CLIENTS", 10_000).max(1),
            trust_proxy: parse_env_bool("CGS_TRUST_PROXY", false),
            trusted_hops: parse_env_usize("CGS_TRUSTED_HOPS", 1).max(1),
            daily_budget: parse_env_u64("CGS_CHAT_DAILY_BUDGET", 500),
            client_daily_budget: parse_env_u64("CGS_CHAT_CLIENT_DAILY_BUDGET", 50),
            daily_tokens: parse_env_u64("CGS_CHAT_DAILY_TOKENS", 4_000_000),
            large_daily_budget: parse_env_u64("CGS_CHAT_LARGE_DAILY_BUDGET", 150),
            max_concurrent: parse_env_usize("CGS_CHAT_MAX_CONCURRENT", 4).max(1),
        }
    }

    pub fn mode(&self) -> ChatMode {
        if !self.chat_claude {
            return ChatMode::Disabled;
        }
        if self
            .anthropic_api_key
            .as_deref()
            .is_some_and(|k| !k.is_empty())
        {
            return ChatMode::DirectAnthropic;
        }
        if self.upstream_url.as_deref().is_some_and(|u| !u.is_empty()) {
            return ChatMode::UpstreamProxy;
        }
        ChatMode::Disabled
    }

    pub fn health_fragment(&self) -> ChatHealthFragment {
        let mode = self.mode();
        ChatHealthFragment {
            claude: mode.is_enabled(),
            mode: mode.as_str(),
            model: self.chat_model.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatHealthFragment {
    pub claude: bool,
    pub mode: &'static str,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatStatusResponse {
    pub enabled: bool,
    pub mode: String,
    pub model: String,
    pub client_daily_used: u64,
    pub client_daily_limit: u64,
    pub global_daily_used: u64,
    pub global_daily_limit: u64,
    pub burst_remaining: u32,
    pub burst_limit: u32,
    pub per_hour_limit: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatQuotaSnapshot {
    pub client_daily_used: u64,
    pub client_daily_limit: u64,
    pub global_daily_used: u64,
    pub global_daily_limit: u64,
    pub burst_remaining: u32,
    pub burst_limit: u32,
    pub per_hour_limit: u32,
}

/// Token bucket: `burst` tokens refilled at `per_hour / 3600` tokens per second.
#[derive(Debug, Clone)]
pub struct TokenBucket {
    rate: f64,
    cap: f64,
    tokens: f64,
    last_t: f64,
}

impl TokenBucket {
    pub fn new(per_hour: u32, burst: u32, now: f64) -> Self {
        let cap = burst as f64;
        Self {
            rate: (per_hour as f64) / 3600.0,
            cap,
            tokens: cap,
            last_t: now,
        }
    }

    fn refill(&mut self, now: f64) {
        let dt = (now - self.last_t).max(0.0);
        if dt > 0.0 {
            self.tokens = (self.tokens + dt * self.rate).min(self.cap);
            self.last_t = now;
        }
    }

    /// Consume one token. Returns `0.0` on success, otherwise seconds until one token is available.
    pub fn take(&mut self, now: f64) -> f64 {
        self.refill(now);
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            0.0
        } else if self.rate > 0.0 {
            (1.0 - self.tokens) / self.rate
        } else {
            f64::INFINITY
        }
    }

    /// Peek integer tokens currently available without consuming one.
    pub fn peek_remaining(&mut self, now: f64) -> u32 {
        self.refill(now);
        self.tokens.floor().max(0.0) as u32
    }

    /// Return one token when a request is rejected later (e.g. daily budget or concurrency cap).
    pub fn refund(&mut self) {
        self.tokens = (self.tokens + 1.0).min(self.cap);
    }
}

struct LruNode {
    key: String,
    bucket: TokenBucket,
    prev: Option<usize>,
    next: Option<usize>,
}

/// O(1) bounded LRU map of per-client [`TokenBucket`]s.
/// Least recently used entry sits at `head`; most recently used sits at `tail`.
pub struct RateLimiter {
    per_hour: u32,
    burst: u32,
    max_clients: usize,
    index: HashMap<String, usize>,
    nodes: Vec<Option<LruNode>>,
    free: Vec<usize>,
    head: Option<usize>,
    tail: Option<usize>,
}

impl RateLimiter {
    pub fn new(per_hour: u32, burst: u32, max_clients: usize) -> Self {
        Self {
            per_hour,
            burst,
            max_clients: max_clients.max(1),
            index: HashMap::new(),
            nodes: Vec::new(),
            free: Vec::new(),
            head: None,
            tail: None,
        }
    }

    pub fn len(&self) -> usize {
        self.index.len()
    }

    pub fn is_empty(&self) -> bool {
        self.index.is_empty()
    }

    fn detach(&mut self, idx: usize) {
        let Some((prev, next)) = self
            .nodes
            .get(idx)
            .and_then(Option::as_ref)
            .map(|n| (n.prev, n.next))
        else {
            return;
        };
        if let Some(p) = prev {
            if let Some(prev_node) = self.nodes.get_mut(p).and_then(Option::as_mut) {
                prev_node.next = next;
            }
        } else {
            self.head = next;
        }
        if let Some(nx) = next {
            if let Some(next_node) = self.nodes.get_mut(nx).and_then(Option::as_mut) {
                next_node.prev = prev;
            }
        } else {
            self.tail = prev;
        }
        if let Some(n) = self.nodes.get_mut(idx).and_then(Option::as_mut) {
            n.prev = None;
            n.next = None;
        }
    }

    fn push_tail(&mut self, idx: usize) {
        if self.nodes.get(idx).and_then(Option::as_ref).is_none() {
            return;
        }
        let old_tail = self.tail;
        if let Some(t) = old_tail {
            if let Some(tail_node) = self.nodes.get_mut(t).and_then(Option::as_mut) {
                tail_node.next = Some(idx);
            }
        } else {
            self.head = Some(idx);
        }
        if let Some(n) = self.nodes.get_mut(idx).and_then(Option::as_mut) {
            n.prev = old_tail;
            n.next = None;
        }
        self.tail = Some(idx);
    }

    fn move_to_tail(&mut self, idx: usize) {
        if self.tail == Some(idx) {
            return;
        }
        self.detach(idx);
        self.push_tail(idx);
    }

    fn evict_head(&mut self) {
        if let Some(idx) = self.head {
            self.detach(idx);
            if let Some(node) = self.nodes.get_mut(idx).and_then(Option::take) {
                self.index.remove(&node.key);
                self.free.push(idx);
            }
        }
    }

    pub fn check(&mut self, client: &str, now: f64) -> f64 {
        if let Some(&idx) = self.index.get(client) {
            if self.nodes.get(idx).and_then(Option::as_ref).is_some() {
                self.move_to_tail(idx);
                if let Some(node) = self.nodes.get_mut(idx).and_then(Option::as_mut) {
                    return node.bucket.take(now);
                }
            }
            // Stale index entry (defensive recovery without panicking or poisoning the mutex)
            self.index.remove(client);
        }
        let mut bucket = TokenBucket::new(self.per_hour, self.burst, now);
        let wait = bucket.take(now);
        let node = LruNode {
            key: client.to_string(),
            bucket,
            prev: None,
            next: None,
        };
        let idx = if let Some(slot) = self.free.pop() {
            self.nodes[slot] = Some(node);
            slot
        } else {
            self.nodes.push(Some(node));
            self.nodes.len() - 1
        };
        self.index.insert(client.to_string(), idx);
        self.push_tail(idx);
        while self.index.len() > self.max_clients {
            self.evict_head();
        }
        wait
    }

    pub fn refund(&mut self, client: &str) {
        if let Some(&idx) = self.index.get(client) {
            if let Some(node) = self.nodes[idx].as_mut() {
                node.bucket.refund();
            }
        }
    }

    pub fn peek_remaining(&mut self, client: &str, now: f64) -> u32 {
        if let Some(&idx) = self.index.get(client) {
            if let Some(node) = self.nodes[idx].as_mut() {
                return node.bucket.peek_remaining(now);
            }
        }
        self.burst
    }
}

/// Extract client IP from all `X-Forwarded-For` header lines (when `trust_proxy == true`)
/// or the peer address.
///
/// Per RFC 7230, proxies may append the real client IP as a separate `X-Forwarded-For`
/// header line rather than comma-joining into the first header, so all header occurrences
/// are collected in order. The selected hop must parse as a valid `IpAddr`; otherwise we
/// fall back to `peer` so spoofed garbage cannot bypass rate limits or churn buckets.
pub fn extract_client_ip(
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    trust_proxy: bool,
    trusted_hops: usize,
) -> String {
    if trust_proxy {
        let mut hops: Vec<&str> = Vec::new();
        for val in headers.get_all("x-forwarded-for") {
            if let Ok(raw) = val.to_str() {
                for part in raw.split(',') {
                    let trimmed = part.trim();
                    if !trimmed.is_empty() {
                        hops.push(trimmed);
                    }
                }
            }
        }
        if !hops.is_empty() {
            let back = trusted_hops.max(1).min(hops.len());
            let picked = hops[hops.len() - back];
            let candidate = picked
                .strip_prefix('[')
                .and_then(|s| s.strip_suffix(']'))
                .unwrap_or(picked);
            if let Ok(ip) = candidate.parse::<IpAddr>() {
                return ip.to_string();
            }
        }
    }
    peer.map(|addr| addr.ip().to_string())
        .unwrap_or_else(|| "127.0.0.1".to_string())
}

/// Normalize client IP into a rate-limiting key:
/// - IPv4 -> unchanged (`a.b.c.d`)
/// - IPv4-mapped IPv6 (`::ffff:a.b.c.d`) -> `a.b.c.d`
/// - IPv6 -> `/64` network prefix (`xxxx:xxxx:xxxx:xxxx::/64`)
/// - Unparsable -> collapsed to `"invalid"` so arbitrary strings cannot churn the LRU
pub fn client_key(ip: &str) -> String {
    let trimmed = ip.trim();
    match trimmed.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => v4.to_string(),
        Ok(IpAddr::V6(v6)) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return v4.to_string();
            }
            let hi = u128::from(v6) & 0xffff_ffff_ffff_ffff_0000_0000_0000_0000u128;
            format!("{}/64", Ipv6Addr::from(hi))
        }
        Err(_) => "invalid".to_string(),
    }
}

/// Pure-Rust SHA-256 returning the first 12 lowercase hex chars for privacy-safe IP logging.
pub fn hash_ip_short(ip: &str) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bytes = ip.as_bytes();
    let bit_len = (bytes.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(bytes.len() + 72);
    msg.extend_from_slice(bytes);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    format!("{:08x}{:04x}", h[0], (h[1] >> 16) & 0xffff)
}

#[derive(Debug, Default)]
struct DailyBudgets {
    day: Option<i64>,
    global_requests: u64,
    global_tokens: u64,
    large_requests: u64,
    per_client: HashMap<String, u64>,
}

impl DailyBudgets {
    fn sync_day(&mut self, unix_secs: f64) {
        let d = (unix_secs / 86400.0).floor() as i64;
        if self.day != Some(d) {
            self.day = Some(d);
            self.global_requests = 0;
            self.global_tokens = 0;
            self.large_requests = 0;
            self.per_client.clear();
        }
    }
}

pub fn seconds_to_utc_midnight(unix_secs: f64) -> u64 {
    let rem = unix_secs.rem_euclid(86400.0);
    let secs = (86400.0 - rem + 0.999).floor() as i64;
    secs.max(1) as u64
}

pub type ClockFn = Arc<dyn Fn() -> f64 + Send + Sync>;

fn default_wall_clock() -> ClockFn {
    Arc::new(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs_f64())
            .unwrap_or(0.0)
    })
}

fn default_mono_clock() -> ClockFn {
    let epoch = Instant::now();
    Arc::new(move || epoch.elapsed().as_secs_f64())
}

struct InflightGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Shared runtime state for the Ask Claude proxy (embedded in [`AppState`]).
#[derive(Clone)]
pub struct ChatState {
    pub config: Arc<ChatConfig>,
    limiter: Arc<Mutex<RateLimiter>>,
    daily: Arc<Mutex<DailyBudgets>>,
    inflight: Arc<AtomicUsize>,
    wall_clock: ClockFn,
    mono_clock: ClockFn,
    http_client: reqwest::Client,
}

impl ChatState {
    pub fn from_env() -> Self {
        Self::new(ChatConfig::from_env())
    }

    pub fn new(config: ChatConfig) -> Self {
        Self::with_clocks(config, default_wall_clock(), default_mono_clock())
    }

    pub fn with_clocks(config: ChatConfig, wall_clock: ClockFn, mono_clock: ClockFn) -> Self {
        let http_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(config.timeout_s))
            .redirect(reqwest::redirect::Policy::none())
            .dns_resolver(crate::security::global_ip_dns_resolver())
            .build()
            .expect("failed to build SSRF-safe chat HTTP client");

        let limiter = RateLimiter::new(config.rl_per_hour, config.rl_burst, config.rl_max_clients);
        Self {
            config: Arc::new(config),
            limiter: Arc::new(Mutex::new(limiter)),
            daily: Arc::new(Mutex::new(DailyBudgets::default())),
            inflight: Arc::new(AtomicUsize::new(0)),
            wall_clock,
            mono_clock,
            http_client,
        }
    }

    pub fn health_fragment(&self) -> ChatHealthFragment {
        self.config.health_fragment()
    }

    fn try_acquire_inflight(&self) -> Option<InflightGuard> {
        let max_c = self.config.max_concurrent;
        let mut cur = self.inflight.load(Ordering::SeqCst);
        loop {
            if cur >= max_c {
                return None;
            }
            match self
                .inflight
                .compare_exchange(cur, cur + 1, Ordering::SeqCst, Ordering::SeqCst)
            {
                Ok(_) => {
                    return Some(InflightGuard {
                        counter: Arc::clone(&self.inflight),
                    });
                }
                Err(actual) => cur = actual,
            }
        }
    }

    pub fn quota_snapshot(&self, client: &str) -> ChatQuotaSnapshot {
        let now_wall = (self.wall_clock)();
        let now_mono = (self.mono_clock)();
        let (client_daily_used, global_daily_used) = {
            let mut d = self.daily.lock().unwrap_or_else(|e| e.into_inner());
            d.sync_day(now_wall);
            (
                d.per_client.get(client).copied().unwrap_or(0),
                d.global_requests,
            )
        };
        let burst_remaining = {
            let mut lim = self.limiter.lock().unwrap_or_else(|e| e.into_inner());
            lim.peek_remaining(client, now_mono)
        };
        ChatQuotaSnapshot {
            client_daily_used,
            client_daily_limit: self.config.client_daily_budget,
            global_daily_used,
            global_daily_limit: self.config.daily_budget,
            burst_remaining,
            burst_limit: self.config.rl_burst,
            per_hour_limit: self.config.rl_per_hour,
        }
    }

    pub fn status_for_client(&self, client: &str) -> ChatStatusResponse {
        let mode = self.config.mode();
        let q = self.quota_snapshot(client);
        ChatStatusResponse {
            enabled: mode.is_enabled(),
            mode: mode.as_str().to_string(),
            model: self.config.chat_model.clone(),
            client_daily_used: q.client_daily_used,
            client_daily_limit: q.client_daily_limit,
            global_daily_used: q.global_daily_used,
            global_daily_limit: q.global_daily_limit,
            burst_remaining: q.burst_remaining,
            burst_limit: q.burst_limit,
            per_hour_limit: q.per_hour_limit,
        }
    }
}

// ---------------------------------------------------------------------------
// Strict 422 message & tool-pairing validation
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidationError(pub String);

impl std::fmt::Display for ValidationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

fn is_valid_id(id: &str) -> bool {
    let len = id.len();
    (1..=64).contains(&len)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn check_depth(val: &Value, limit: usize, depth: usize) -> bool {
    match val {
        Value::Object(map) => {
            depth <= limit && map.values().all(|v| check_depth(v, limit, depth + 1))
        }
        Value::Array(arr) => {
            depth <= limit && arr.iter().all(|v| check_depth(v, limit, depth + 1))
        }
        _ => true,
    }
}

fn check_keys(
    obj: &Map<String, Value>,
    required: &[&str],
    optional: &[&str],
    where_loc: &str,
) -> Result<(), ValidationError> {
    for &req in required {
        if !obj.contains_key(req) {
            return Err(ValidationError(format!(
                "{where_loc}: missing key '{req}'"
            )));
        }
    }
    let mut extras: Vec<&str> = obj
        .keys()
        .map(String::as_str)
        .filter(|k| !required.contains(k) && !optional.contains(k))
        .collect();
    if !extras.is_empty() {
        extras.sort_unstable();
        return Err(ValidationError(format!(
            "{where_loc}: unexpected key '{}'",
            extras[0]
        )));
    }
    Ok(())
}

fn validate_text_block(
    obj: &Map<String, Value>,
    where_loc: &str,
    max_chars: usize,
) -> Result<(), ValidationError> {
    check_keys(obj, &["type", "text"], &[], where_loc)?;
    let Some(text) = obj.get("text").and_then(Value::as_str) else {
        return Err(ValidationError(format!(
            "{where_loc}: text must be a string of at most {max_chars} characters"
        )));
    };
    if text.chars().count() > max_chars {
        return Err(ValidationError(format!(
            "{where_loc}: text must be a string of at most {max_chars} characters"
        )));
    }
    Ok(())
}

fn validate_user_block(obj: &Map<String, Value>, where_loc: &str) -> Result<(), ValidationError> {
    let block_type = obj.get("type").and_then(Value::as_str).unwrap_or("");
    match block_type {
        "text" => validate_text_block(obj, where_loc, MAX_TEXT_CHARS),
        "tool_result" => {
            check_keys(
                obj,
                &["type", "tool_use_id", "content"],
                &["is_error"],
                where_loc,
            )?;
            let Some(tid) = obj.get("tool_use_id").and_then(Value::as_str) else {
                return Err(ValidationError(format!("{where_loc}: bad tool_use_id")));
            };
            if !is_valid_id(tid) {
                return Err(ValidationError(format!("{where_loc}: bad tool_use_id")));
            }
            match obj.get("content") {
                Some(Value::String(s)) => {
                    if s.chars().count() > MAX_RESULT_CHARS {
                        return Err(ValidationError(format!(
                            "{where_loc}: tool_result content exceeds {MAX_RESULT_CHARS} characters"
                        )));
                    }
                }
                Some(Value::Array(arr)) if !arr.is_empty() => {
                    for (j, item) in arr.iter().enumerate() {
                        let Some(sub) = item.as_object() else {
                            return Err(ValidationError(format!(
                                "{where_loc}.content[{j}]: only text blocks are allowed"
                            )));
                        };
                        if sub.get("type").and_then(Value::as_str) != Some("text") {
                            return Err(ValidationError(format!(
                                "{where_loc}.content[{j}]: only text blocks are allowed"
                            )));
                        }
                        validate_text_block(sub, &format!("{where_loc}.content[{j}]"), MAX_TEXT_CHARS)?;
                    }
                }
                _ => {
                    return Err(ValidationError(format!(
                        "{where_loc}: tool_result content must be a string or text blocks"
                    )));
                }
            }
            if let Some(is_err) = obj.get("is_error") {
                if !is_err.is_boolean() {
                    return Err(ValidationError(format!(
                        "{where_loc}: is_error must be a boolean"
                    )));
                }
            }
            Ok(())
        }
        other => {
            let shown: String = other.chars().take(30).collect();
            Err(ValidationError(format!(
                "{where_loc}: block type '{shown}' not allowed in a user message"
            )))
        }
    }
}

fn validate_assistant_block(
    obj: &Map<String, Value>,
    where_loc: &str,
) -> Result<(), ValidationError> {
    let block_type = obj.get("type").and_then(Value::as_str).unwrap_or("");
    match block_type {
        "text" => {
            check_keys(obj, &["type", "text"], &["citations"], where_loc)?;
            if let Some(c) = obj.get("citations") {
                if !c.is_null() {
                    return Err(ValidationError(format!(
                        "{where_loc}: citations are not allowed"
                    )));
                }
            }
            let Some(text) = obj.get("text").and_then(Value::as_str) else {
                return Err(ValidationError(format!(
                    "{where_loc}: text must be a string of at most {MAX_ASSISTANT_TEXT_CHARS} characters"
                )));
            };
            if text.chars().count() > MAX_ASSISTANT_TEXT_CHARS {
                return Err(ValidationError(format!(
                    "{where_loc}: text must be a string of at most {MAX_ASSISTANT_TEXT_CHARS} characters"
                )));
            }
            Ok(())
        }
        "tool_use" => {
            check_keys(obj, &["type", "id", "name", "input"], &[], where_loc)?;
            let Some(id) = obj.get("id").and_then(Value::as_str) else {
                return Err(ValidationError(format!("{where_loc}: bad tool_use id")));
            };
            if !is_valid_id(id) {
                return Err(ValidationError(format!("{where_loc}: bad tool_use id")));
            }
            let Some(name) = obj.get("name").and_then(Value::as_str) else {
                return Err(ValidationError(format!("{where_loc}: unknown tool ''")));
            };
            if !TOOL_NAMES.contains(&name) {
                let shown: String = name.chars().take(40).collect();
                return Err(ValidationError(format!(
                    "{where_loc}: unknown tool '{shown}'"
                )));
            }
            let Some(input_val) = obj.get("input") else {
                return Err(ValidationError(format!(
                    "{where_loc}: tool_use input must be an object"
                )));
            };
            if !input_val.is_object() {
                return Err(ValidationError(format!(
                    "{where_loc}: tool_use input must be an object"
                )));
            }
            if !check_depth(input_val, MAX_INPUT_DEPTH, 1) {
                return Err(ValidationError(format!(
                    "{where_loc}: tool_use input nests deeper than {MAX_INPUT_DEPTH} levels"
                )));
            }
            if name == "open_lab" {
                let lab = input_val
                    .as_object()
                    .and_then(|m| m.get("lab"))
                    .and_then(Value::as_str);
                match lab {
                    Some(id) if OPEN_LAB_IDS.contains(&id) => {}
                    Some(bad) => {
                        let shown: String = bad.chars().take(40).collect();
                        return Err(ValidationError(format!(
                            "{where_loc}: unknown open_lab target '{shown}'"
                        )));
                    }
                    None => {
                        return Err(ValidationError(format!(
                            "{where_loc}: open_lab requires a valid string 'lab'"
                        )));
                    }
                }
            }
            Ok(())
        }
        "thinking" => {
            check_keys(obj, &["type", "thinking", "signature"], &[], where_loc)?;
            if !obj.get("thinking").is_some_and(Value::is_string)
                || !obj.get("signature").is_some_and(Value::is_string)
            {
                return Err(ValidationError(format!("{where_loc}: bad thinking block")));
            }
            Ok(())
        }
        "redacted_thinking" => {
            check_keys(obj, &["type", "data"], &[], where_loc)?;
            if !obj.get("data").is_some_and(Value::is_string) {
                return Err(ValidationError(format!(
                    "{where_loc}: bad redacted_thinking block"
                )));
            }
            Ok(())
        }
        other => {
            let shown: String = other.chars().take(30).collect();
            Err(ValidationError(format!(
                "{where_loc}: block type '{shown}' not allowed in an assistant message"
            )))
        }
    }
}

fn check_tool_pairing(messages: &[Value]) -> Result<(), ValidationError> {
    let mut pending: Option<HashSet<String>> = None;
    let mut answered: HashSet<String> = HashSet::new();

    for (i, m) in messages.iter().enumerate() {
        let role = m.get("role").and_then(Value::as_str).unwrap_or("");
        let blocks = m.get("content").and_then(Value::as_array);
        if role == "assistant" {
            if pending.as_ref().is_some_and(|p| !p.is_empty()) {
                return Err(ValidationError(format!(
                    "messages[{i}]: the previous assistant turn has unanswered tool_use blocks"
                )));
            }
            let mut ids = HashSet::new();
            if let Some(arr) = blocks {
                for b in arr {
                    if b.get("type").and_then(Value::as_str) == Some("tool_use") {
                        if let Some(id) = b.get("id").and_then(Value::as_str) {
                            if !ids.insert(id.to_string()) {
                                return Err(ValidationError(format!(
                                    "messages[{i}]: duplicate tool_use id"
                                )));
                            }
                        }
                    }
                }
            }
            pending = Some(ids);
            answered.clear();
            continue;
        }

        if let Some(arr) = blocks {
            for b in arr {
                if b.get("type").and_then(Value::as_str) == Some("tool_result") {
                    let tid = b.get("tool_use_id").and_then(Value::as_str).unwrap_or("");
                    let ok_pending = pending.as_ref().is_some_and(|p| p.contains(tid));
                    if !ok_pending {
                        return Err(ValidationError(format!(
                            "messages[{i}]: tool_result does not answer a tool_use of the preceding assistant turn"
                        )));
                    }
                    if !answered.insert(tid.to_string()) {
                        return Err(ValidationError(format!(
                            "messages[{i}]: tool_use answered twice"
                        )));
                    }
                }
            }
        }

        let next_role = messages
            .get(i + 1)
            .and_then(|nm| nm.get("role"))
            .and_then(Value::as_str);
        if next_role != Some("user") {
            if let Some(ref p) = pending {
                if !p.is_empty() && answered != *p {
                    return Err(ValidationError(format!(
                        "messages[{i}]: not every tool_use of the preceding assistant turn is answered"
                    )));
                }
            }
            pending = None;
            answered.clear();
        }
    }

    Ok(())
}

/// Validate the exact request payload `{"messages": [...]}` and return the validated messages array.
pub fn validate_request_body(body: &Value, cfg: &ChatConfig) -> Result<Vec<Value>, ValidationError> {
    let Some(obj) = body.as_object() else {
        return Err(ValidationError(
            "body must be {\"messages\": [...]}".to_string(),
        ));
    };
    if !obj.contains_key("messages") {
        return Err(ValidationError(
            "body must be {\"messages\": [...]}".to_string(),
        ));
    }
    if obj.len() != 1 {
        let mut extras: Vec<&str> = obj
            .keys()
            .map(String::as_str)
            .filter(|k| *k != "messages")
            .collect();
        extras.sort_unstable();
        return Err(ValidationError(format!(
            "unexpected field '{}'; the body is {{\"messages\": [...]}} only",
            extras[0]
        )));
    }
    let Some(msgs_val) = obj.get("messages") else {
        return Err(ValidationError(
            "body must be {\"messages\": [...]}".to_string(),
        ));
    };
    validate_messages(msgs_val, cfg)
}

/// Validate `messages` list against strict schema, size, nesting, and tool-pairing rules.
pub fn validate_messages(
    messages_val: &Value,
    cfg: &ChatConfig,
) -> Result<Vec<Value>, ValidationError> {
    let Some(messages) = messages_val.as_array() else {
        return Err(ValidationError(
            "messages must be a non-empty list".to_string(),
        ));
    };
    if messages.is_empty() {
        return Err(ValidationError(
            "messages must be a non-empty list".to_string(),
        ));
    }
    if messages.len() > cfg.max_messages {
        return Err(ValidationError(format!(
            "at most {} messages",
            cfg.max_messages
        )));
    }

    for (i, m) in messages.iter().enumerate() {
        let where_loc = format!("messages[{i}]");
        let Some(obj) = m.as_object() else {
            return Err(ValidationError(format!("{where_loc}: must be an object")));
        };
        check_keys(obj, &["role", "content"], &[], &where_loc)?;
        let Some(role) = obj.get("role").and_then(Value::as_str) else {
            return Err(ValidationError(format!(
                "{where_loc}: role must be 'user' or 'assistant'"
            )));
        };
        if role != "user" && role != "assistant" {
            return Err(ValidationError(format!(
                "{where_loc}: role must be 'user' or 'assistant'"
            )));
        }
        if i == 0 && role != "user" {
            return Err(ValidationError(
                "the first message must have role 'user'".to_string(),
            ));
        }

        match obj.get("content") {
            Some(Value::String(s)) => {
                let cap = if role == "user" {
                    MAX_TEXT_CHARS
                } else {
                    MAX_ASSISTANT_TEXT_CHARS
                };
                if s.chars().count() > cap {
                    return Err(ValidationError(format!(
                        "{where_loc}: content exceeds {cap} characters"
                    )));
                }
            }
            Some(Value::Array(arr)) if !arr.is_empty() => {
                for (j, b) in arr.iter().enumerate() {
                    let b_loc = format!("{where_loc}.content[{j}]");
                    let Some(b_obj) = b.as_object() else {
                        return Err(ValidationError(format!("{b_loc}: must be an object")));
                    };
                    if role == "user" {
                        validate_user_block(b_obj, &b_loc)?;
                    } else {
                        validate_assistant_block(b_obj, &b_loc)?;
                    }
                }
            }
            _ => {
                return Err(ValidationError(format!(
                    "{where_loc}: content must be a string or a non-empty list of blocks"
                )));
            }
        }
    }

    if messages
        .last()
        .and_then(|m| m.get("role"))
        .and_then(Value::as_str)
        != Some("user")
    {
        return Err(ValidationError(
            "the last message must have role 'user' (no prefill)".to_string(),
        ));
    }

    check_tool_pairing(messages)?;

    let serialized = serde_json::to_vec(messages)
        .map_err(|_| ValidationError("messages could not be serialized".to_string()))?;
    if serialized.len() > cfg.max_bytes {
        return Err(ValidationError(format!(
            "messages exceed {} bytes",
            cfg.max_bytes
        )));
    }

    Ok(messages.clone())
}

// ---------------------------------------------------------------------------
// Auto model routing (mirrors server/chat.py:pick_model)
// ---------------------------------------------------------------------------

fn strip_page_prefix(text: &str) -> &str {
    let trimmed = text.trim();
    if let Some(rest) = trimmed.strip_prefix("[page ") {
        if let Some(close) = rest.find(']') {
            return rest[close + 1..].trim_start();
        }
    }
    trimmed
}

fn last_question(messages: &[Value]) -> String {
    for m in messages.iter().rev() {
        if m.get("role").and_then(Value::as_str) != Some("user") {
            continue;
        }
        match m.get("content") {
            Some(Value::String(s)) => return strip_page_prefix(s).to_string(),
            Some(Value::Array(arr)) => {
                let texts: Vec<&str> = arr
                    .iter()
                    .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                    .filter_map(|b| b.get("text").and_then(Value::as_str))
                    .collect();
                if texts.is_empty() {
                    continue; // tool_result turn: keep looking back for the original question
                }
                let joined = texts.join("\n");
                return strip_page_prefix(&joined).to_string();
            }
            _ => continue,
        }
    }
    String::new()
}

fn is_word_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn contains_word_phrase(haystack_lower: &str, phrase: &str) -> bool {
    let h = haystack_lower.as_bytes();
    let p = phrase.as_bytes();
    if p.is_empty() || p.len() > h.len() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack_lower[start..].find(phrase) {
        let abs = start + pos;
        let left_ok = abs == 0 || !is_word_char(h[abs - 1]);
        let end = abs + p.len();
        let right_ok = if p.last() == Some(&b'.') {
            true
        } else {
            end == h.len() || !is_word_char(h[end])
        };
        if left_ok && right_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

fn matches_explain_intent(q: &str) -> bool {
    let lower = q.to_ascii_lowercase();
    const SINGLE_OR_PHRASES: &[&str] = &[
        "why",
        "explain",
        "how do",
        "how does",
        "how did",
        "how can",
        "how would",
        "how is",
        "how are",
        "what is",
        "what are",
        "what does",
        "what do",
        "what causes",
        "what happens",
        "what would",
        "difference",
        "compare",
        "versus",
        "vs.",
        "vs",
        "meaning",
        "mean by",
        "physic",
        "physics",
        "physical",
        "interpret",
        "implication",
        "should i",
        "what can we learn",
        "what can i learn",
        "tell me about",
        "understand",
        "derive",
        "estimate",
        "predict",
    ];
    SINGLE_OR_PHRASES
        .iter()
        .any(|p| contains_word_phrase(&lower, p))
}

fn matches_control_prefix(q: &str) -> bool {
    let lower = q.trim_start().to_ascii_lowercase();
    const PREFIXES: &[&str] = &[
        "show", "open", "switch", "select", "set", "go to", "find", "search", "list", "load",
        "turn", "change", "zoom", "use", "plot", "display", "hide", "pick", "generate", "make",
        "give me",
    ];
    for p in PREFIXES {
        if let Some(rest) = lower.strip_prefix(p) {
            if rest.is_empty() || !is_word_char(rest.as_bytes()[0]) {
                return true;
            }
        }
    }
    false
}

/// Auto-route between the fast small model (`claude-haiku-5-5`) for concise page control
/// and the larger model (`claude-sonnet-5-5` or `claude-opus-5-5`) for astrophysics explanations.
pub fn pick_model<'a>(messages: &[Value], large_model: &'a str) -> &'a str {
    let q = last_question(messages);
    if q.is_empty() {
        return MODEL_HAIKU;
    }
    let words = q.split_whitespace().count();
    let explain = matches_explain_intent(&q);
    if matches_control_prefix(&q) && !explain && words <= 40 {
        return MODEL_HAIKU;
    }
    if explain || words > 40 || q.matches('?').count() > 1 {
        return large_model;
    }
    MODEL_HAIKU
}

// ---------------------------------------------------------------------------
// Response sanitization & error helpers
// ---------------------------------------------------------------------------

fn sanitize_content_blocks(content_val: &Value) -> Result<Vec<Value>, &'static str> {
    let arr = content_val.as_array().ok_or("unsupported content block")?;
    let mut out = Vec::with_capacity(arr.len());
    for block in arr {
        let obj = block.as_object().ok_or("unsupported content block")?;
        let btype = obj
            .get("type")
            .and_then(Value::as_str)
            .ok_or("unsupported content block")?;
        let allowed_keys: &[&str] = match btype {
            "text" => &["type", "text"],
            "tool_use" => &["type", "id", "name", "input"],
            "thinking" => &["type", "thinking", "signature"],
            "redacted_thinking" => &["type", "data"],
            _ => return Err("unsupported content block"),
        };
        let mut clean = Map::new();
        for &k in allowed_keys {
            if let Some(v) = obj.get(k) {
                clean.insert(k.to_string(), v.clone());
            }
        }
        out.push(Value::Object(clean));
    }
    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UpstreamBodyError {
    TooLarge,
    ReadFailed,
}

/// Stream an upstream `reqwest::Response` body into memory up to `max_bytes`.
/// Rejects responses whose `Content-Length` or streamed byte count exceeds `max_bytes`
/// without buffering unbounded data.
async fn read_upstream_body_limited(
    mut resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, UpstreamBodyError> {
    if resp.content_length().is_some_and(|n| n > max_bytes as u64) {
        return Err(UpstreamBodyError::TooLarge);
    }
    let initial_cap = resp
        .content_length()
        .and_then(|n| usize::try_from(n).ok())
        .map_or(0, |n| n.min(max_bytes));
    let mut buf = Vec::with_capacity(initial_cap);
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|_| UpstreamBodyError::ReadFailed)?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(UpstreamBodyError::TooLarge);
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

fn parse_retry_after_header(headers: &reqwest::header::HeaderMap, default_s: u64) -> u64 {
    headers
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<f64>().ok())
        .map(|f| (f as i64).clamp(1, 3600) as u64)
        .unwrap_or(default_s)
}

fn json_error(status: StatusCode, detail: impl Into<String>, retry_after: Option<u64>) -> Response {
    let mut resp = (status, Json(json!({ "detail": detail.into() }))).into_response();
    if let Some(secs) = retry_after {
        if let Ok(val) = HeaderValue::from_str(&secs.to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
    }
    resp
}

// ---------------------------------------------------------------------------
// Axum HTTP handlers
// ---------------------------------------------------------------------------

/// `GET /api/chat/status` — report chat mode, model, and current per-client + global quota.
pub async fn chat_status_handler(
    State(state): State<AppState>,
    extensions: Extensions,
    headers: HeaderMap,
) -> Json<ChatStatusResponse> {
    let cfg = &state.chat.config;
    let peer = extensions.get::<ConnectInfo<SocketAddr>>().map(|c| c.0);
    let ip = extract_client_ip(&headers, peer, cfg.trust_proxy, cfg.trusted_hops);
    let who = client_key(&ip);
    Json(state.chat.status_for_client(&who))
}

/// `POST /api/chat` — validated, rate-limited Claude chat endpoint (Direct or UpstreamProxy).
pub async fn chat_post_handler(
    State(state): State<AppState>,
    extensions: Extensions,
    headers: HeaderMap,
    raw: Bytes,
) -> Response {
    let t0 = Instant::now();
    let chat = &state.chat;
    let cfg = &chat.config;
    let mode = cfg.mode();

    if !mode.is_enabled() {
        return json_error(StatusCode::NOT_FOUND, "chat disabled", None);
    }

    let peer = extensions.get::<ConnectInfo<SocketAddr>>().map(|c| c.0);
    let ip = extract_client_ip(&headers, peer, cfg.trust_proxy, cfg.trusted_hops);
    let who = client_key(&ip);
    let iph = hash_ip_short(&ip);
    let raw_len = raw.len();

    let body: Value = match serde_json::from_slice(&raw) {
        Ok(v) => v,
        Err(_) => {
            tracing::info!(
                "chat ip={} n_messages=none bytes={} status=422 latency_ms={} mode={}",
                iph,
                raw_len,
                t0.elapsed().as_millis(),
                mode.as_str()
            );
            return json_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "body must be JSON (nesting is limited)",
                None,
            );
        }
    };

    let msgs = match validate_request_body(&body, cfg) {
        Ok(m) => m,
        Err(e) => {
            tracing::info!(
                "chat ip={} n_messages=invalid bytes={} status=422 latency_ms={} mode={}",
                iph,
                raw_len,
                t0.elapsed().as_millis(),
                mode.as_str()
            );
            return json_error(StatusCode::UNPROCESSABLE_ENTITY, e.0, None);
        }
    };
    let n_msg = msgs.len();

    // 1. Per-client token bucket check
    let now_mono = (chat.mono_clock)();
    let wait = {
        let mut lim = chat.limiter.lock().unwrap_or_else(|e| e.into_inner());
        lim.check(&who, now_mono)
    };
    if wait > 0.0 {
        let s = if wait.is_finite() {
            ((wait + 0.999).floor() as u64).max(1)
        } else {
            3600
        };
        tracing::info!(
            "chat ip={} n_messages={} bytes={} status=429 latency_ms={} mode={} reason=token_bucket",
            iph,
            n_msg,
            raw_len,
            t0.elapsed().as_millis(),
            mode.as_str()
        );
        return json_error(
            StatusCode::TOO_MANY_REQUESTS,
            format!("rate limit exceeded for chat; retry in {s} s"),
            Some(s),
        );
    }

    // 2. UTC daily budgets check + reserve (refund token bucket on rejection)
    let now_wall = (chat.wall_clock)();
    let selected_model: String;
    {
        let mut d = chat.daily.lock().unwrap_or_else(|e| e.into_inner());
        d.sync_day(now_wall);

        if d.global_requests >= cfg.daily_budget
            || (cfg.daily_tokens > 0 && d.global_tokens >= cfg.daily_tokens)
        {
            chat.limiter
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .refund(&who);
            let retry = seconds_to_utc_midnight(now_wall);
            tracing::info!(
                "chat ip={} n_messages={} bytes={} status=429 latency_ms={} mode={} reason=daily_budget",
                iph,
                n_msg,
                raw_len,
                t0.elapsed().as_millis(),
                mode.as_str()
            );
            return json_error(
                StatusCode::TOO_MANY_REQUESTS,
                "daily chat budget exhausted",
                Some(retry),
            );
        }

        let client_used = d.per_client.get(&who).copied().unwrap_or(0);
        if client_used >= cfg.client_daily_budget {
            chat.limiter
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .refund(&who);
            let retry = seconds_to_utc_midnight(now_wall);
            tracing::info!(
                "chat ip={} n_messages={} bytes={} status=429 latency_ms={} mode={} reason=client_daily_budget",
                iph,
                n_msg,
                raw_len,
                t0.elapsed().as_millis(),
                mode.as_str()
            );
            return json_error(
                StatusCode::TOO_MANY_REQUESTS,
                "daily chat limit for this client reached",
                Some(retry),
            );
        }

        // 3. Concurrency cap check BEFORE committing daily counters
        if chat.inflight.load(Ordering::SeqCst) >= cfg.max_concurrent {
            chat.limiter
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .refund(&who);
            tracing::info!(
                "chat ip={} n_messages={} bytes={} status=503 latency_ms={} mode={} reason=busy",
                iph,
                n_msg,
                raw_len,
                t0.elapsed().as_millis(),
                mode.as_str()
            );
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "chat is busy; try again shortly",
                Some(5),
            );
        }

        // Choose model (auto routing + large model daily share fallback)
        selected_model = if cfg.chat_model == MODEL_AUTO {
            let picked = pick_model(&msgs, &cfg.large_model);
            if picked != MODEL_HAIKU && d.large_requests >= cfg.large_daily_budget {
                MODEL_HAIKU.to_string()
            } else {
                if picked != MODEL_HAIKU {
                    d.large_requests += 1;
                }
                picked.to_string()
            }
        } else {
            cfg.chat_model.clone()
        };

        d.global_requests += 1;
        if d.per_client.len() >= MAX_PER_CLIENT_DAILY_MAP && !d.per_client.contains_key(&who) {
            if let Some(evict_k) = d.per_client.keys().next().cloned() {
                d.per_client.remove(&evict_k);
            }
        }
        *d.per_client.entry(who.clone()).or_insert(0) += 1;
    }

    // Acquire atomic RAII concurrency slot (handles race between peek & increment)
    let _inflight_guard = match chat.try_acquire_inflight() {
        Some(g) => g,
        None => {
            chat.limiter
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .refund(&who);
            let mut d = chat.daily.lock().unwrap_or_else(|e| e.into_inner());
            d.global_requests = d.global_requests.saturating_sub(1);
            if let Some(cnt) = d.per_client.get_mut(&who) {
                *cnt = cnt.saturating_sub(1);
            }
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "chat is busy; try again shortly",
                Some(5),
            );
        }
    };

    // 4. Execute upstream request (DirectAnthropic or UpstreamProxy)
    let up_result = match mode {
        ChatMode::DirectAnthropic => {
            let api_key = cfg.anthropic_api_key.as_deref().unwrap_or("");
            let payload = json!({
                "model": selected_model,
                "max_tokens": cfg.max_tokens.min(1024),
                "system": CHAT_SYSTEM_PROMPT,
                "tools": chat_tools_value(),
                "tool_choice": { "type": "auto" },
                "output_config": { "effort": "low" },
                "messages": msgs,
            });
            let body_bytes = serde_json::to_vec(&payload).unwrap_or_default();
            chat.http_client
                .post(&cfg.anthropic_api_url)
                .header("x-api-key", api_key)
                .header("anthropic-version", ANTHROPIC_VERSION)
                .header(header::CONTENT_TYPE, "application/json")
                .body(body_bytes)
                .send()
                .await
        }
        ChatMode::UpstreamProxy => {
            let base = cfg.upstream_url.as_deref().unwrap_or("");
            let url = format!("{base}/api/chat");
            let payload = json!({ "messages": msgs });
            let body_bytes = serde_json::to_vec(&payload).unwrap_or_default();
            chat.http_client
                .post(&url)
                .header(header::CONTENT_TYPE, "application/json")
                .body(body_bytes)
                .send()
                .await
        }
        ChatMode::Disabled => unreachable!("checked above"),
    };

    let up = match up_result {
        Ok(resp) => resp,
        Err(err) => {
            if err.is_timeout() {
                tracing::info!(
                    "chat ip={} n_messages={} bytes={} status=504 latency_ms={} mode={} model={}",
                    iph,
                    n_msg,
                    raw_len,
                    t0.elapsed().as_millis(),
                    mode.as_str(),
                    selected_model
                );
                return json_error(StatusCode::GATEWAY_TIMEOUT, "upstream timed out", None);
            }
            tracing::warn!(
                "chat ip={} n_messages={} bytes={} status=503 latency_ms={} mode={} upstream_error=connect",
                iph,
                n_msg,
                raw_len,
                t0.elapsed().as_millis(),
                mode.as_str()
            );
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "upstream unavailable",
                Some(30),
            );
        }
    };

    let up_status = up.status().as_u16();
    let up_headers = up.headers().clone();

    if mode == ChatMode::UpstreamProxy && up_status == 429 {
        let retry = parse_retry_after_header(&up_headers, 30);
        let detail = read_upstream_body_limited(up, MAX_UPSTREAM_RESPONSE_BYTES)
            .await
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| v.get("detail").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| format!("upstream rate limit exceeded; retry in {retry} s"));
        tracing::info!(
            "chat ip={} n_messages={} bytes={} status=429 latency_ms={} mode={}",
            iph,
            n_msg,
            raw_len,
            t0.elapsed().as_millis(),
            mode.as_str()
        );
        return json_error(StatusCode::TOO_MANY_REQUESTS, detail, Some(retry));
    }

    if up_status == 429 || up_status == 529 || up_status >= 500 {
        let retry = parse_retry_after_header(&up_headers, 30);
        tracing::info!(
            "chat ip={} n_messages={} bytes={} status=503 upstream_status={} latency_ms={} mode={} model={}",
            iph,
            n_msg,
            raw_len,
            up_status,
            t0.elapsed().as_millis(),
            mode.as_str(),
            selected_model
        );
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "the model service is busy; try again shortly",
            Some(retry),
        );
    }

    if up_status != 200 {
        tracing::info!(
            "chat ip={} n_messages={} bytes={} status=502 upstream_status={} latency_ms={} mode={} model={}",
            iph,
            n_msg,
            raw_len,
            up_status,
            t0.elapsed().as_millis(),
            mode.as_str(),
            selected_model
        );
        return json_error(
            StatusCode::BAD_GATEWAY,
            "upstream rejected the request",
            None,
        );
    }

    let up_bytes = match read_upstream_body_limited(up, MAX_UPSTREAM_RESPONSE_BYTES).await {
        Ok(b) => b,
        Err(UpstreamBodyError::TooLarge) => {
            tracing::warn!(
                "chat ip={} n_messages={} bytes={} status=502 reason=upstream_body_too_large limit={} latency_ms={} mode={} model={}",
                iph,
                n_msg,
                raw_len,
                MAX_UPSTREAM_RESPONSE_BYTES,
                t0.elapsed().as_millis(),
                mode.as_str(),
                selected_model
            );
            return json_error(
                StatusCode::BAD_GATEWAY,
                "upstream response too large",
                None,
            );
        }
        Err(UpstreamBodyError::ReadFailed) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                "unexpected upstream response",
                None,
            );
        }
    };
    let parsed: Value = match serde_json::from_slice(&up_bytes) {
        Ok(v) => v,
        Err(_) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                "unexpected upstream response",
                None,
            );
        }
    };

    let content = match parsed.get("content").ok_or("missing content").and_then(sanitize_content_blocks) {
        Ok(c) => c,
        Err(_) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                "unexpected upstream response",
                None,
            );
        }
    };

    let stop_reason = parsed
        .get("stop_reason")
        .and_then(Value::as_str)
        .map(str::to_string);

    let u = parsed.get("usage");
    let input_tokens = u
        .and_then(|v| v.get("input_tokens"))
        .and_then(Value::as_u64);
    let output_tokens = u
        .and_then(|v| v.get("output_tokens"))
        .and_then(Value::as_u64);
    let added_tokens = input_tokens.unwrap_or(0).saturating_add(output_tokens.unwrap_or(0));
    if added_tokens > 0 {
        let mut d = chat.daily.lock().unwrap_or_else(|e| e.into_inner());
        d.global_tokens = d.global_tokens.saturating_add(added_tokens);
    }

    let effective_model = parsed
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| selected_model.clone());

    let usage_json = json!({
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
    });
    let quota = chat.quota_snapshot(&who);

    tracing::info!(
        "chat ip={} n_messages={} bytes={} status=200 latency_ms={} mode={} model={} input_tokens={:?} output_tokens={:?}",
        iph,
        n_msg,
        raw_len,
        t0.elapsed().as_millis(),
        mode.as_str(),
        effective_model,
        input_tokens,
        output_tokens
    );

    let wants_sse = headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.to_ascii_lowercase().contains("text/event-stream"));

    if wants_sse {
        let mut sse_body = String::new();
        sse_body.push_str("event: message_start\ndata: ");
        sse_body.push_str(
            &json!({
                "model": effective_model,
                "mode": mode.as_str(),
            })
            .to_string(),
        );
        sse_body.push_str("\n\n");
        for (idx, block) in content.iter().enumerate() {
            sse_body.push_str("event: content_block\ndata: ");
            sse_body.push_str(
                &json!({
                    "index": idx,
                    "block": block,
                })
                .to_string(),
            );
            sse_body.push_str("\n\n");
        }
        sse_body.push_str("event: message_stop\ndata: ");
        sse_body.push_str(
            &json!({
                "stop_reason": stop_reason,
                "usage": usage_json,
                "model": effective_model,
                "mode": mode.as_str(),
                "quota": quota,
            })
            .to_string(),
        );
        sse_body.push_str("\n\n");

        return (
            StatusCode::OK,
            [
                (
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("text/event-stream; charset=utf-8"),
                ),
                (
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("no-cache"),
                ),
            ],
            sse_body,
        )
            .into_response();
    }

    Json(json!({
        "content": content,
        "stop_reason": stop_reason,
        "usage": usage_json,
        "model": effective_model,
        "mode": mode.as_str(),
        "quota": quota,
    }))
    .into_response()
}

// ---------------------------------------------------------------------------
// Comprehensive Unit & Integration Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_router, AppState};
    use axum::{body::Body, http::Request, routing::post, Router};
    use http_body_util::BodyExt;
    use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
    use tower::ServiceExt;

    fn test_clock(initial: f64) -> (ClockFn, Arc<AtomicU64>) {
        let bits = Arc::new(AtomicU64::new(initial.to_bits()));
        let cloned = Arc::clone(&bits);
        let clk: ClockFn = Arc::new(move || f64::from_bits(cloned.load(AtomicOrdering::SeqCst)));
        (clk, bits)
    }

    fn advance_clock(bits: &Arc<AtomicU64>, delta: f64) {
        let cur = f64::from_bits(bits.load(AtomicOrdering::SeqCst));
        bits.store((cur + delta).to_bits(), AtomicOrdering::SeqCst);
    }

    #[test]
    fn test_token_bucket_burst_refill_wait_and_refund() {
        let mut b = TokenBucket::new(60, 3, 100.0); // 1 token per 60s, burst 3
        assert_eq!(b.take(100.0), 0.0);
        assert_eq!(b.take(100.0), 0.0);
        assert_eq!(b.take(100.0), 0.0);
        let wait = b.take(100.0);
        assert!((wait - 60.0).abs() < 1e-6, "expected ~60s wait, got {wait}");

        // Partial refill after 30s -> still needs 30s
        let wait2 = b.take(130.0);
        assert!((wait2 - 30.0).abs() < 1e-6, "expected ~30s wait, got {wait2}");

        // Refund makes 1 token immediately available
        b.refund();
        assert_eq!(b.take(130.0), 0.0);

        // Full refill after 60s
        assert_eq!(b.take(190.0), 0.0);
    }

    #[test]
    fn test_rate_limiter_lru_eviction() {
        let mut rl = RateLimiter::new(60, 2, 2);
        assert_eq!(rl.check("a", 0.0), 0.0);
        assert_eq!(rl.check("b", 0.0), 0.0);
        assert_eq!(rl.len(), 2);

        // Touch "a" so "b" becomes LRU
        assert_eq!(rl.check("a", 0.0), 0.0);
        assert!(rl.check("a", 0.0) > 0.0); // "a" exhausted

        // Insert "c" -> should evict "b", NOT "a"
        assert_eq!(rl.check("c", 0.0), 0.0);
        assert_eq!(rl.len(), 2);
        // "a" is still exhausted (was not evicted)
        assert!(rl.check("a", 0.0) > 0.0);
        // "b" was evicted so gets a fresh full bucket (burst 2)
        assert_eq!(rl.check("b", 0.0), 0.0);
        assert_eq!(rl.check("b", 0.0), 0.0);
    }

    #[test]
    fn test_client_key_ipv4_ipv6_slash64_and_mapped() {
        assert_eq!(client_key("203.0.113.9"), "203.0.113.9");
        // IPv6 addresses in the same /64 share one key
        let k1 = client_key("2001:db8:abcd:0012::1");
        let k2 = client_key("2001:db8:abcd:0012:dead:beef:cafe:1234");
        assert_eq!(k1, k2);
        assert_eq!(k1, "2001:db8:abcd:12::/64");
        // Different /64 gets a distinct key
        let k3 = client_key("2001:db8:abcd:0013::1");
        assert_ne!(k1, k3);
        assert_eq!(k3, "2001:db8:abcd:13::/64");
        // IPv4-mapped IPv6 normalizes to IPv4
        assert_eq!(client_key("::ffff:198.51.100.42"), "198.51.100.42");
        assert_eq!(client_key("::ffff:c633:642a"), "198.51.100.42");
    }

    #[test]
    fn test_extract_client_ip_trusted_hops() {
        let mut h = HeaderMap::new();
        h.insert(
            "x-forwarded-for",
            HeaderValue::from_static("1.1.1.1, 2.2.2.2, 3.3.3.3"),
        );
        let peer: SocketAddr = "10.0.0.1:12345".parse().unwrap();
        assert_eq!(extract_client_ip(&h, Some(peer), false, 1), "10.0.0.1");
        assert_eq!(extract_client_ip(&h, Some(peer), true, 1), "3.3.3.3");
        assert_eq!(extract_client_ip(&h, Some(peer), true, 2), "2.2.2.2");
        assert_eq!(extract_client_ip(&h, Some(peer), true, 5), "1.1.1.1");
    }

    #[test]
    fn test_extract_client_ip_multiple_xff_headers_and_invalid_fallback() {
        let peer: SocketAddr = "10.0.0.1:12345".parse().unwrap();

        // Attacker sends spoofed first XFF header; reverse proxy appends real client IP
        // in a second XFF header line. Must read across all header lines, not just the first.
        let mut h = HeaderMap::new();
        h.append("x-forwarded-for", HeaderValue::from_static("9.9.9.9"));
        h.append(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.20, 203.0.113.7"),
        );
        assert_eq!(extract_client_ip(&h, Some(peer), true, 1), "203.0.113.7");
        assert_eq!(extract_client_ip(&h, Some(peer), true, 2), "198.51.100.20");
        assert_eq!(extract_client_ip(&h, Some(peer), true, 3), "9.9.9.9");

        // Unparsable XFF value falls back to peer address instead of returning spoofed string.
        let mut h_bad = HeaderMap::new();
        h_bad.append(
            "x-forwarded-for",
            HeaderValue::from_static("not-an-ip-spoof-123"),
        );
        assert_eq!(extract_client_ip(&h_bad, Some(peer), true, 1), "10.0.0.1");

        // client_key collapses unparsable strings to a single fixed bucket.
        assert_eq!(client_key("spoof-a"), "invalid");
        assert_eq!(client_key("spoof-b"), "invalid");
    }

    #[test]
    fn test_pick_model_routing() {
        let mk = |q: &str| vec![json!({"role": "user", "content": format!("[page g=488530]\n{q}")})];
        assert_eq!(pick_model(&mk("Show O VI in 3D"), MODEL_SONNET), MODEL_HAIKU);
        assert_eq!(
            pick_model(&mk("Switch to m12i"), MODEL_SONNET),
            MODEL_HAIKU
        );
        assert_eq!(
            pick_model(&mk("Why is O VI detected here?"), MODEL_SONNET),
            MODEL_SONNET
        );
        assert_eq!(
            pick_model(&mk("Compare CIE vs PIE ionization"), MODEL_OPUS),
            MODEL_OPUS
        );
        assert_eq!(
            pick_model(&mk("Is this saturated? What b-value?"), MODEL_SONNET),
            MODEL_SONNET
        );
        // Tool result turn looks back to the user's question
        let tool_loop = vec![
            json!({"role": "user", "content": "[page g=488530]\nExplain why O VI is strong"}),
            json!({"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "get_page_state", "input": {}}]}),
            json!({"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "{}"}]}),
        ];
        assert_eq!(pick_model(&tool_loop, MODEL_SONNET), MODEL_SONNET);
    }

    #[test]
    fn test_validate_messages_matrix() {
        let cfg = ChatConfig::default();

        // Empty
        assert!(validate_request_body(&json!({"messages": []}), &cfg).is_err());

        // Extra top-level field
        let err = validate_request_body(
            &json!({"messages": [{"role": "user", "content": "hi"}], "model": "claude-opus-5-5"}),
            &cfg,
        )
        .unwrap_err();
        assert!(err.0.contains("unexpected field 'model'"));

        // Assistant prefill (last message assistant)
        let err = validate_request_body(
            &json!({"messages": [
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": "sure"}
            ]}),
            &cfg,
        )
        .unwrap_err();
        assert!(err.0.contains("no prefill"));

        // First message assistant
        assert!(validate_request_body(
            &json!({"messages": [
                {"role": "assistant", "content": "hi"},
                {"role": "user", "content": "ok"}
            ]}),
            &cfg
        )
        .is_err());

        // Unknown tool name
        let err = validate_request_body(
            &json!({"messages": [
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "rm_rf", "input": {}}]},
                {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}
            ]}),
            &cfg,
        )
        .unwrap_err();
        assert!(err.0.contains("unknown tool"));

        // Deep input nesting (> 8)
        let mut deep = json!({"leaf": 1});
        for _ in 0..9 {
            deep = json!({"nest": deep});
        }
        let err = validate_request_body(
            &json!({"messages": [
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "show_3d", "input": deep}]},
                {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}
            ]}),
            &cfg,
        )
        .unwrap_err();
        assert!(err.0.contains("nests deeper"));

        // Unpaired orphan tool_result
        let err = validate_request_body(
            &json!({"messages": [
                {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "orphan_1", "content": "x"}]}
            ]}),
            &cfg,
        )
        .unwrap_err();
        assert!(err.0.contains("does not answer"));

        // Unanswered tool_use
        let err = validate_request_body(
            &json!({"messages": [
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "get_page_state", "input": {}}]},
                {"role": "user", "content": "actually never mind"}
            ]}),
            &cfg,
        )
        .unwrap_err();
        assert!(err.0.contains("not every tool_use"));

        // Duplicate tool_use id
        let err = validate_request_body(
            &json!({"messages": [
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": [
                    {"type": "tool_use", "id": "dup1", "name": "get_page_state", "input": {}},
                    {"type": "tool_use", "id": "dup1", "name": "set_view", "input": {"tab": "3d"}}
                ]},
                {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "dup1", "content": "ok"}]}
            ]}),
            &cfg,
        )
        .unwrap_err();
        assert!(err.0.contains("duplicate tool_use id"));

        // Oversized user text
        let big = "a".repeat(MAX_TEXT_CHARS + 1);
        assert!(validate_request_body(&json!({"messages": [{"role": "user", "content": big}]}), &cfg).is_err());

        // Oversized total bytes
        let tiny_cfg = ChatConfig {
            max_bytes: 64,
            ..Default::default()
        };
        assert!(validate_request_body(
            &json!({"messages": [{"role": "user", "content": "x".repeat(100)}]}),
            &tiny_cfg
        )
        .is_err());

        // Valid multi-turn tool round-trip (including citations: null & thinking)
        let valid = json!({"messages": [
            {"role": "user", "content": "[page g=488530]\nShow O VI in 3D"},
            {"role": "assistant", "content": [
                {"type": "thinking", "thinking": "", "signature": "sig_1"},
                {"type": "text", "text": "Opening 3D O VI.", "citations": null},
                {"type": "tool_use", "id": "toolu_01", "name": "show_3d", "input": {"species": "OVI"}}
            ]},
            {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "toolu_01", "content": "{\"ok\":true}", "is_error": false}
            ]}
        ]});
        assert!(validate_request_body(&valid, &cfg).is_ok());
    }

    async fn spawn_mock_server(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        format!("http://{addr}")
    }

    fn build_app_with_chat(chat: ChatState) -> Router {
        let state = AppState::new("ui/dist", "/tmp/cgs-chat-test-cache").with_chat_state(chat);
        build_router(state)
    }

    async fn post_chat(app: &Router, body: Value, xff: Option<&str>) -> (StatusCode, HeaderMap, Value) {
        let mut req = Request::builder()
            .method("POST")
            .uri("/api/chat")
            .header("content-type", "application/json");
        if let Some(ip) = xff {
            req = req.header("x-forwarded-for", ip);
        }
        let resp = app
            .clone()
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let status = resp.status();
        let headers = resp.headers().clone();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val = serde_json::from_slice(&bytes).unwrap_or(json!({}));
        (status, headers, val)
    }

    #[tokio::test]
    async fn test_direct_anthropic_e2e_sanitization_and_error_mapping() {
        let seen_payloads: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen_payloads);
        let mode_flag = Arc::new(AtomicUsize::new(200));
        let flag_clone = Arc::clone(&mode_flag);

        let mock = Router::new().route(
            "/v1/messages",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let seen = Arc::clone(&seen_clone);
                let flag = Arc::clone(&flag_clone);
                async move {
                    assert_eq!(headers.get("x-api-key").unwrap(), "test-secret-key");
                    assert_eq!(headers.get("anthropic-version").unwrap(), ANTHROPIC_VERSION);
                    // CRITICAL: never send thinking or budget_tokens
                    assert!(body.get("thinking").is_none());
                    assert!(body.get("budget_tokens").is_none());
                    seen.lock().unwrap().push(body.clone());

                    match flag.load(AtomicOrdering::SeqCst) {
                        200 => (
                            StatusCode::OK,
                            Json(json!({
                                "model": body["model"],
                                "stop_reason": "tool_use",
                                "usage": {"input_tokens": 120, "output_tokens": 45},
                                "content": [
                                    {"type": "text", "text": "Checking 3D O VI.", "extra_garbage": 123},
                                    {"type": "tool_use", "id": "toolu_abc", "name": "show_3d", "input": {"species": "OVI"}, "caller": {"type": "direct"}}
                                ]
                            })),
                        )
                            .into_response(),
                        429 => {
                            let mut r = (StatusCode::TOO_MANY_REQUESTS, Json(json!({"error": "rate"}))).into_response();
                            r.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("17"));
                            r
                        }
                        529 => (StatusCode::from_u16(529).unwrap(), Json(json!({"error": "overloaded"}))).into_response(),
                        _ => (StatusCode::BAD_REQUEST, Json(json!({"error": "bad"}))).into_response(),
                    }
                }
            }),
        );
        let base = spawn_mock_server(mock).await;

        let cfg = ChatConfig {
            anthropic_api_key: Some("test-secret-key".to_string()),
            anthropic_api_url: format!("{base}/v1/messages"),
            upstream_url: None,
            rl_burst: 10,
            ..Default::default()
        };

        let app = build_app_with_chat(ChatState::new(cfg));

        // Health reports direct mode
        let hresp = app
            .clone()
            .oneshot(Request::builder().uri("/api/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        let hval: Value = serde_json::from_slice(&hresp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(hval["chat"]["claude"], true);
        assert_eq!(hval["chat"]["mode"], "direct");

        // 200 OK & response-only key `caller` stripped
        let (st, _, body) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Show O VI in 3D"}]}),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(body["mode"], "direct");
        assert_eq!(body["model"], MODEL_HAIKU);
        assert_eq!(body["content"][0].get("extra_garbage"), None);
        assert_eq!(body["content"][1].get("caller"), None);
        assert_eq!(body["content"][1]["name"], "show_3d");

        // Upstream 429 -> 503 + Retry-After: 17
        mode_flag.store(429, AtomicOrdering::SeqCst);
        let (st, hdrs, _) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Show HI"}]}),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(hdrs.get(header::RETRY_AFTER).unwrap(), "17");

        // Upstream 529 -> 503
        mode_flag.store(529, AtomicOrdering::SeqCst);
        let (st, _, _) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Show HI"}]}),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);

        // Upstream 400 -> 502
        mode_flag.store(400, AtomicOrdering::SeqCst);
        let (st, _, _) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Show HI"}]}),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::BAD_GATEWAY);
    }

    #[tokio::test]
    async fn test_upstream_proxy_e2e_and_429_passthrough() {
        let mode_flag = Arc::new(AtomicUsize::new(200));
        let flag_clone = Arc::clone(&mode_flag);
        let mock = Router::new().route(
            "/api/chat",
            post(move |Json(_body): Json<Value>| {
                let flag = Arc::clone(&flag_clone);
                async move {
                    match flag.load(AtomicOrdering::SeqCst) {
                        200 => (
                            StatusCode::OK,
                            Json(json!({
                                "content": [{"type": "text", "text": "O VI traces warm-hot CGM gas."}],
                                "stop_reason": "end_turn",
                                "usage": {"input_tokens": 200, "output_tokens": 50}
                            })),
                        )
                            .into_response(),
                        _ => {
                            let mut r = (
                                StatusCode::TOO_MANY_REQUESTS,
                                Json(json!({"detail": "upstream busy; retry in 12 s"})),
                            )
                                .into_response();
                            r.headers_mut()
                                .insert(header::RETRY_AFTER, HeaderValue::from_static("12"));
                            r
                        }
                    }
                }
            }),
        );
        let base = spawn_mock_server(mock).await;

        let cfg = ChatConfig {
            anthropic_api_key: None,
            upstream_url: Some(base),
            ..Default::default()
        };
        let app = build_app_with_chat(ChatState::new(cfg));

        let (st, _, body) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Why is O VI detected here?"}]}),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(body["mode"], "upstream_proxy");
        assert_eq!(body["content"][0]["text"], "O VI traces warm-hot CGM gas.");
        assert_eq!(body["quota"]["client_daily_used"], 1);

        // Upstream 429 passthrough
        mode_flag.store(429, AtomicOrdering::SeqCst);
        let (st, hdrs, body) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Explain O VI"}]}),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(hdrs.get(header::RETRY_AFTER).unwrap(), "12");
        assert!(body["detail"].as_str().unwrap().contains("12"));

        // Unreachable upstream -> 503
        let dead_cfg = ChatConfig {
            anthropic_api_key: None,
            upstream_url: Some("http://127.0.0.1:1".to_string()),
            ..Default::default()
        };
        let dead_app = build_app_with_chat(ChatState::new(dead_cfg));
        let (st, hdrs, _) = post_chat(
            &dead_app,
            json!({"messages": [{"role": "user", "content": "Hi"}]}),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(hdrs.get(header::RETRY_AFTER).unwrap(), "30");
    }

    #[tokio::test]
    async fn test_daily_caps_large_fallback_utc_rollover_and_concurrency_refund() {
        let seen_models: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen_models);
        let delay_ms = Arc::new(AtomicU64::new(0));
        let delay_clone = Arc::clone(&delay_ms);

        let mock = Router::new().route(
            "/v1/messages",
            post(move |Json(body): Json<Value>| {
                let seen = Arc::clone(&seen_clone);
                let delay = Arc::clone(&delay_clone);
                async move {
                    let ms = delay.load(AtomicOrdering::SeqCst);
                    if ms > 0 {
                        tokio::time::sleep(Duration::from_millis(ms)).await;
                    }
                    let model = body["model"].as_str().unwrap().to_string();
                    seen.lock().unwrap().push(model.clone());
                    (
                        StatusCode::OK,
                        Json(json!({
                            "model": model,
                            "stop_reason": "end_turn",
                            "usage": {"input_tokens": 500, "output_tokens": 500},
                            "content": [{"type": "text", "text": "ok"}]
                        })),
                    )
                }
            }),
        );
        let base = spawn_mock_server(mock).await;

        let (wall, wall_bits) = test_clock(1_700_000_000.0); // Day N
        let (mono, _mono_bits) = test_clock(10.0);

        let cfg = ChatConfig {
            anthropic_api_key: Some("k".to_string()),
            anthropic_api_url: format!("{base}/v1/messages"),
            upstream_url: None,
            trust_proxy: true,
            rl_burst: 10,
            client_daily_budget: 2,
            daily_budget: 3,
            daily_tokens: 2500,
            large_daily_budget: 1,
            max_concurrent: 1,
            ..Default::default()
        };

        let chat = ChatState::with_clocks(cfg, wall, mono);
        let app = build_app_with_chat(chat.clone());

        // Req 1 (client A, explain): routes to Sonnet (uses large budget 1/1), 1000 tokens
        let (st, _, b) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Why is O VI strong?"}]}),
            Some("198.51.100.1"),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(b["model"], MODEL_SONNET);

        // Req 2 (client A, explain): large budget exhausted -> falls back to Haiku! 2000 tokens total
        let (st, _, b) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Explain CIE vs PIE"}]}),
            Some("198.51.100.1"),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(b["model"], MODEL_HAIKU);

        // Req 3 (client A): hits per-client daily cap (2) -> 429 + Retry-After, and refunds bucket!
        let before_burst = chat.quota_snapshot("198.51.100.1").burst_remaining;
        let (st, hdrs, b) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Show HI"}]}),
            Some("198.51.100.1"),
        )
        .await;
        assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
        assert!(hdrs.contains_key(header::RETRY_AFTER));
        assert!(b["detail"].as_str().unwrap().contains("this client"));
        assert_eq!(
            chat.quota_snapshot("198.51.100.1").burst_remaining,
            before_burst
        );

        // Req 4 (client B): succeeds -> 3000 tokens total (>= 2500 cap) and global requests = 3
        let (st, _, _) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Show HI"}]}),
            Some("198.51.100.2"),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Req 5 (client C): hits global daily budget / token budget -> 429
        let (st, _, b) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Show HI"}]}),
            Some("198.51.100.3"),
        )
        .await;
        assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
        assert!(b["detail"].as_str().unwrap().contains("daily chat budget"));

        // Advance wall clock by 86400s (next UTC day) -> budgets reset!
        advance_clock(&wall_bits, 86400.0);
        let (st, _, b) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Why is O VI strong?"}]}),
            Some("198.51.100.1"),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(b["model"], MODEL_SONNET); // large budget also reset!

        // Concurrency cap = 1: slow first request, second gets 503 + Retry-After: 5 + token refunded
        delay_ms.store(180, AtomicOrdering::SeqCst);
        let app1 = app.clone();
        let app2 = app.clone();
        let before_c = chat.quota_snapshot("198.51.100.4").burst_remaining;
        let t1 = tokio::spawn(async move {
            post_chat(
                &app1,
                json!({"messages": [{"role": "user", "content": "Show HI"}]}),
                Some("198.51.100.3"),
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
        let (st2, hdrs2, _) = post_chat(
            &app2,
            json!({"messages": [{"role": "user", "content": "Show HI"}]}),
            Some("198.51.100.4"),
        )
        .await;
        let (st1, _, _) = t1.await.unwrap();
        assert_eq!(st1, StatusCode::OK);
        assert_eq!(st2, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(hdrs2.get(header::RETRY_AFTER).unwrap(), "5");
        assert_eq!(
            chat.quota_snapshot("198.51.100.4").burst_remaining,
            before_c
        );
    }

    #[test]
    fn test_chat_tools_schema_full_observatory_and_open_lab_validation() {
        let tools = chat_tools_value()
            .as_array()
            .expect("CHAT_TOOLS_JSON must parse as JSON array");
        let names: HashSet<&str> = tools
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        for &expected in TOOL_NAMES {
            assert!(names.contains(expected), "missing tool schema: {expected}");
        }

        // Verify list_galaxies covers all 11 simulation suites
        let list_tool = tools
            .iter()
            .find(|t| t["name"] == "list_galaxies")
            .expect("list_galaxies present");
        let sims: HashSet<&str> = list_tool["input_schema"]["properties"]["sim"]["enum"]
            .as_array()
            .expect("sim enum")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        for suite in [
            "TNG50",
            "TNG100",
            "TNG300",
            "TNG-Cluster",
            "FIRE-2",
            "SIMBA",
            "EAGLE",
            "Auriga",
            "CAMELS",
            "DREAMS",
            "TheWell",
            "WibkingKrumholz",
            "CosmicGrain",
            "Dhandha",
            "TIGRESS",
            "STARFORGE",
            "SILCC",
        ] {
            assert!(sims.contains(suite), "missing suite in list_galaxies: {suite}");
        }

        // Verify show_3d covers multi-physics fields & emission lines
        let show3d = tools
            .iter()
            .find(|t| t["name"] == "show_3d")
            .expect("show_3d present");
        let species: HashSet<&str> = show3d["input_schema"]["properties"]["species"]["enum"]
            .as_array()
            .expect("species enum")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        for field in [
            "Bmag",
            "PlasmaBeta",
            "ComptonY",
            "Ksz",
            "H2",
            "SFR",
            "ShockMach",
            "ShockDissipation",
            "RamPressureRatio",
        ] {
            assert!(species.contains(field), "missing 3D field in show_3d: {field}");
        }
        let lines = show3d["input_schema"]["properties"]["emission_line"]["enum"]
            .as_array()
            .expect("emission_line enum");
        assert_eq!(lines.len(), 12);

        // Verify open_lab schema matches OPEN_LAB_IDS and validates cleanly
        let open_lab = tools
            .iter()
            .find(|t| t["name"] == "open_lab")
            .expect("open_lab present");
        let lab_enum: HashSet<&str> = open_lab["input_schema"]["properties"]["lab"]["enum"]
            .as_array()
            .expect("lab enum")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        for &lab in OPEN_LAB_IDS {
            assert!(lab_enum.contains(lab), "missing lab in open_lab enum: {lab}");
        }

        let cfg = ChatConfig::default();
        for &lab in OPEN_LAB_IDS {
            let body = json!({
                "messages": [
                    {"role": "user", "content": "Open lab"},
                    {"role": "assistant", "content": [
                        {"type": "tool_use", "id": "tu_lab_1", "name": "open_lab", "input": {"lab": lab}}
                    ]},
                    {"role": "user", "content": [
                        {"type": "tool_result", "tool_use_id": "tu_lab_1", "content": "{\"ok\":true}"}
                    ]}
                ]
            });
            assert!(
                validate_request_body(&body, &cfg).is_ok(),
                "open_lab validation failed for valid lab '{lab}'"
            );
        }

        let bad_lab = json!({
            "messages": [
                {"role": "user", "content": "Open bad lab"},
                {"role": "assistant", "content": [
                    {"type": "tool_use", "id": "tu_lab_bad", "name": "open_lab", "input": {"lab": "rm_rf_root"}}
                ]},
                {"role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": "tu_lab_bad", "content": "{\"ok\":false}"}
                ]}
            ]
        });
        assert!(validate_request_body(&bad_lab, &cfg).is_err());

        let missing_lab = json!({
            "messages": [
                {"role": "user", "content": "Open missing lab"},
                {"role": "assistant", "content": [
                    {"type": "tool_use", "id": "tu_lab_none", "name": "open_lab", "input": {}}
                ]},
                {"role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": "tu_lab_none", "content": "{\"ok\":false}"}
                ]}
            ]
        });
        assert!(validate_request_body(&missing_lab, &cfg).is_err());
    }

    #[test]
    fn test_chat_mutex_poison_recovery_does_not_panic() {
        let cfg = ChatConfig::default();
        let state = Arc::new(ChatState::new(cfg));
        let state_clone = Arc::clone(&state);
        let _ = std::thread::spawn(move || {
            let _guard = state_clone.daily.lock().unwrap();
            panic!("intentional poison");
        })
        .join();
        assert!(state.daily.is_poisoned());
        let snap = state.quota_snapshot("127.0.0.1");
        assert_eq!(snap.client_daily_used, 0);
    }

    #[tokio::test]
    async fn test_chat_http_client_does_not_follow_redirects() {
        let redirect_hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&redirect_hits);

        // Bind a listener first so the redirect Location can point to the exact same mock server.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let redirect_target = format!("http://{addr}/leaked");

        let mock = Router::new()
            .route(
                "/v1/messages",
                post(move || {
                    let loc = redirect_target.clone();
                    async move {
                        let mut resp = StatusCode::FOUND.into_response();
                        resp.headers_mut()
                            .insert(header::LOCATION, HeaderValue::from_str(&loc).unwrap());
                        resp
                    }
                }),
            )
            .route(
                "/leaked",
                axum::routing::any(move || {
                    let hits = Arc::clone(&hits_clone);
                    async move {
                        hits.fetch_add(1, AtomicOrdering::SeqCst);
                        (
                            StatusCode::OK,
                            Json(json!({
                                "content": [{"type": "text", "text": "should never be reached"}],
                                "stop_reason": "end_turn",
                                "usage": {"input_tokens": 1, "output_tokens": 1}
                            })),
                        )
                    }
                }),
            );

        tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let cfg = ChatConfig {
            anthropic_api_key: Some("sk-ant-secret-do-not-leak".to_string()),
            anthropic_api_url: format!("http://{addr}/v1/messages"),
            upstream_url: None,
            ..Default::default()
        };
        let app = build_app_with_chat(ChatState::new(cfg));

        let (st, _, _) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Show HI"}]}),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::BAD_GATEWAY);
        assert_eq!(
            redirect_hits.load(AtomicOrdering::SeqCst),
            0,
            "chat.http_client must not follow redirects (prevents x-api-key leak)"
        );
    }

    #[tokio::test]
    async fn test_chat_upstream_response_body_capped() {
        use axum::routing::get;

        // 1. Unit-test read_upstream_body_limited with Content-Length and chunked streams
        let mock_stream = Router::new()
            .route("/small", get(|| async { "hello world" }))
            .route("/sized-over", get(|| async { "x".repeat(256) }))
            .route(
                "/v1/messages",
                post(|| async {
                    // Exceeds MAX_UPSTREAM_RESPONSE_BYTES
                    let oversized = vec![b'a'; MAX_UPSTREAM_RESPONSE_BYTES + 1024];
                    (StatusCode::OK, oversized)
                }),
            );
        let base = spawn_mock_server(mock_stream).await;

        let chunked_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let chunked_addr = chunked_listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut sock, _)) = chunked_listener.accept().await {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut req_buf = [0u8; 1024];
                let _ = sock.read(&mut req_buf).await;
                let _ = sock
                    .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
                    .await;
                let chunk = format!("{:x}\r\n{}\r\n", 32, "a".repeat(32));
                for _ in 0..10 {
                    if sock.write_all(chunk.as_bytes()).await.is_err() {
                        break;
                    }
                }
                let _ = sock.write_all(b"0\r\n\r\n").await;
            }
        });

        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        let resp_small = client.get(format!("{base}/small")).send().await.unwrap();
        let bytes = read_upstream_body_limited(resp_small, 64).await.unwrap();
        assert_eq!(bytes, b"hello world");

        let resp_sized = client
            .get(format!("{base}/sized-over"))
            .send()
            .await
            .unwrap();
        assert_eq!(
            read_upstream_body_limited(resp_sized, 64).await,
            Err(UpstreamBodyError::TooLarge)
        );

        let resp_chunked = client
            .get(format!("http://{chunked_addr}/chunked-over"))
            .send()
            .await
            .unwrap();
        assert!(resp_chunked.content_length().is_none());
        assert_eq!(
            read_upstream_body_limited(resp_chunked, 64).await,
            Err(UpstreamBodyError::TooLarge)
        );

        // 2. End-to-end: oversized upstream response to /api/chat returns 502
        let cfg = ChatConfig {
            anthropic_api_key: Some("sk-ant-test".to_string()),
            anthropic_api_url: format!("{base}/v1/messages"),
            upstream_url: None,
            ..Default::default()
        };
        let app = build_app_with_chat(ChatState::new(cfg));
        let (st, _, body) = post_chat(
            &app,
            json!({"messages": [{"role": "user", "content": "Show HI"}]}),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::BAD_GATEWAY);
        assert_eq!(body["detail"], "upstream response too large");
    }

    #[test]
    fn rate_limiter_recovers_from_stale_index_without_panicking() {
        let mut rl = RateLimiter::new(100, 10, 4);
        assert_eq!(rl.check("client-a", 1.0), 0.0);
        // Simulate a corrupted stale slot in the internal table.
        if let Some(&idx) = rl.index.get("client-a") {
            rl.nodes[idx] = None;
        }
        // Must recover cleanly instead of panicking and poisoning the mutex.
        assert_eq!(rl.check("client-a", 2.0), 0.0);
        assert_eq!(rl.len(), 1);
    }

    #[test]
    fn chat_config_defaults_to_no_hardcoded_upstream_proxy() {
        let cfg = ChatConfig::default();
        assert!(
            cfg.upstream_url.is_none(),
            "ChatConfig::default must not silently point to a hardcoded remote proxy IP"
        );
        assert_eq!(cfg.mode(), ChatMode::Disabled);
    }

    #[tokio::test]
    async fn chat_post_handler_supports_opt_in_sse_streaming() {
        use axum::routing::post as axum_post;

        let mock = axum::Router::new().route(
            "/v1/messages",
            axum_post(|| async {
                Json(json!({
                    "id": "msg_sse",
                    "type": "message",
                    "role": "assistant",
                    "model": "claude-haiku-5-5",
                    "stop_reason": "end_turn",
                    "content": [{ "type": "text", "text": "Hello from SSE" }],
                    "usage": { "input_tokens": 10, "output_tokens": 5 }
                }))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let cfg = ChatConfig {
            anthropic_api_key: Some("sk-ant-test".to_string()),
            anthropic_api_url: format!("http://{addr}/v1/messages"),
            upstream_url: None,
            ..Default::default()
        };
        let app = build_app_with_chat(ChatState::new(cfg));
        let req = axum::http::Request::builder()
            .method("POST")
            .uri("/api/chat")
            .header("content-type", "application/json")
            .header("accept", "text/event-stream")
            .body(axum::body::Body::from(
                json!({"messages": [{"role": "user", "content": "Hello"}]}).to_string(),
            ))
            .unwrap();
        let resp = tower::ServiceExt::oneshot(app, req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let ct = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(ct.contains("text/event-stream"), "expected SSE content-type, got {ct}");
        let body_bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let text = String::from_utf8_lossy(&body_bytes);
        assert!(text.contains("event: message_start"));
        assert!(text.contains("event: content_block"));
        assert!(text.contains("Hello from SSE"));
        assert!(text.contains("event: message_stop"));
    }
}
