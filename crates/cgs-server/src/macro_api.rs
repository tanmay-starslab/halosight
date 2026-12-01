//! Axum HTTP handlers for Wave 46A — ParaView-Style Python Pipeline Macro Recorder
//! & One-Click Executable Jupyter Notebook (`.ipynb`, nbformat 4.5) Compiler:
//!
//! - `POST /api/macro/compile-python`
//! - `POST /api/macro/compile-ipynb`
//! - `POST /api/macro/validate`
//! - `POST /api/macro/batch-plan`

use axum::{http::StatusCode, response::IntoResponse, Json};
use cgs_core::macro_recorder::{
    compile_batch_plan, compile_ipynb, compile_python, validate_pipeline, BatchSweepRequest,
    CompileOptions, MacroPipeline,
};
use serde::Deserialize;
use serde_json::json;

/// Request body accepted by `POST /api/macro/compile-python` and `POST /api/macro/compile-ipynb`.
#[derive(Debug, Deserialize)]
pub struct MacroCompileRequest {
    pub pipeline: MacroPipeline,
    #[serde(default)]
    pub options: CompileOptions,
}

/// Request body accepted by `POST /api/macro/validate` (accepts either `{ "pipeline": ... }`
/// or a direct `.cgs-macro.json` [`MacroPipeline`] payload).
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum MacroValidateRequest {
    Wrapped { pipeline: MacroPipeline },
    Direct(MacroPipeline),
}

impl MacroValidateRequest {
    fn into_pipeline(self) -> MacroPipeline {
        match self {
            Self::Wrapped { pipeline } => pipeline,
            Self::Direct(pipeline) => pipeline,
        }
    }
}

/// `POST /api/macro/compile-python`: Compile a [`MacroPipeline`] into a PEP 8 standalone `.py`
/// script with lifted `PARAMS`, provenance SHA-256, and auto-generated BibTeX citations.
pub async fn macro_compile_python_handler(
    Json(req): Json<MacroCompileRequest>,
) -> impl IntoResponse {
    match compile_python(&req.pipeline, &req.options) {
        Ok(compiled) => (StatusCode::OK, Json(json!(compiled))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": err })),
        )
            .into_response(),
    }
}

/// `POST /api/macro/compile-ipynb`: Compile a [`MacroPipeline`] into a strictly schema-valid
/// Jupyter Notebook (`.ipynb`, nbformat 4.5) JSON document + structured cell previews.
pub async fn macro_compile_ipynb_handler(
    Json(req): Json<MacroCompileRequest>,
) -> impl IntoResponse {
    match compile_ipynb(&req.pipeline, &req.options) {
        Ok(compiled) => (StatusCode::OK, Json(json!(compiled))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": err })),
        )
            .into_response(),
    }
}

/// `POST /api/macro/validate`: Strictly validate a `.cgs-macro.json` bundle, verify its SHA-256
/// integrity fingerprint, lift workflow parameters, and list referenced observatory labs.
pub async fn macro_validate_handler(
    Json(req): Json<MacroValidateRequest>,
) -> impl IntoResponse {
    let report = validate_pipeline(&req.into_pipeline());
    (StatusCode::OK, Json(report))
}

/// `POST /api/macro/batch-plan`: Compile a multi-object batch sweep `.py` and `.ipynb` plan
/// iterating cleanly over target `subhalo_id` / `object_id` / `snapshot` values with CSV export.
pub async fn macro_batch_plan_handler(
    Json(req): Json<BatchSweepRequest>,
) -> impl IntoResponse {
    match compile_batch_plan(&req) {
        Ok(plan) => (StatusCode::OK, Json(json!(plan))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": err })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use cgs_core::macro_recorder::{
        build_demo_cgm_pipeline, BatchPlanResult, CompiledNotebook, CompiledPython,
        MacroValidationReport,
    };
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    fn test_state() -> AppState {
        AppState::new(
            crate::test_temp::unique_test_dir("cgs-macro-test-ui"),
            crate::test_temp::unique_test_dir("cgs-macro-test-cache"),
        )
    }

    #[tokio::test]
    async fn macro_endpoints_compile_validate_and_batch_plan() {
        let app = build_router(test_state());
        let demo = build_demo_cgm_pipeline();

        // 1. POST /api/macro/validate
        let val_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/macro/validate")
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "pipeline": demo }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(val_resp.status(), StatusCode::OK);
        let val_body = val_resp.into_body().collect().await.unwrap().to_bytes();
        let report: MacroValidationReport = serde_json::from_slice(&val_body).unwrap();
        assert!(report.valid);
        assert!(report.integrity_verified);
        assert_eq!(report.enabled_step_count, 7);
        assert!(report.lifted_params.iter().any(|p| p.name == "subhalo_id"));
        assert!(report.lifted_params.iter().any(|p| p.name == "ion"));
        assert!(report.lifted_params.iter().any(|p| p.name == "impact_kpc"));

        // 2. POST /api/macro/compile-python
        let py_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/macro/compile-python")
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "pipeline": demo }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(py_resp.status(), StatusCode::OK);
        let py_body = py_resp.into_body().collect().await.unwrap().to_bytes();
        let compiled_py: CompiledPython = serde_json::from_slice(&py_body).unwrap();
        assert!(compiled_py.filename.ends_with(".py"));
        assert!(compiled_py.python_script.contains("from cgs_client import CgsClient"));
        assert!(compiled_py.python_script.contains("PARAMS: dict[str, object]"));
        assert!(compiled_py.python_script.contains("def run_pipeline"));

        // 3. POST /api/macro/compile-ipynb
        let nb_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/macro/compile-ipynb")
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "pipeline": demo }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(nb_resp.status(), StatusCode::OK);
        let nb_body = nb_resp.into_body().collect().await.unwrap().to_bytes();
        let compiled_nb: CompiledNotebook = serde_json::from_slice(&nb_body).unwrap();
        assert_eq!(compiled_nb.nbformat, 4);
        assert_eq!(compiled_nb.nbformat_minor, 5);
        assert!(compiled_nb.filename.ends_with(".ipynb"));
        let nb_json: Value = serde_json::from_str(&compiled_nb.ipynb_json).unwrap();
        assert_eq!(nb_json["nbformat"].as_u64(), Some(4));
        assert_eq!(nb_json["nbformat_minor"].as_u64(), Some(5));
        assert!(!nb_json["cells"].as_array().unwrap().is_empty());

        // 4. POST /api/macro/batch-plan
        let batch_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/macro/batch-plan")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "pipeline": demo,
                            "sweep_param": "subhalo_id",
                            "targets": [472, 1280, 488530],
                            "output_csv": "cgm_sweep.csv"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(batch_resp.status(), StatusCode::OK);
        let batch_body = batch_resp.into_body().collect().await.unwrap().to_bytes();
        let batch: BatchPlanResult = serde_json::from_slice(&batch_body).unwrap();
        assert_eq!(batch.target_count, 3);
        assert!(batch.python_script.contains("BATCH_TARGETS = [472, 1280, 488530]"));
        let batch_nb: Value = serde_json::from_str(&batch.ipynb_json).unwrap();
        assert_eq!(batch_nb["nbformat"].as_u64(), Some(4));
        assert_eq!(batch_nb["nbformat_minor"].as_u64(), Some(5));
    }

    #[tokio::test]
    async fn macro_batch_plan_rejects_empty_targets() {
        let app = build_router(test_state());
        let demo = build_demo_cgm_pipeline();

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/macro/batch-plan")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "pipeline": demo,
                            "sweep_param": "subhalo_id",
                            "targets": []
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }
}
