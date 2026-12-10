//! Golden Physics, Conservation, and Scaling Benchmarks for `cloudy_toolkit`.

use cgs_core::cloudy_toolkit::{
    cloudy_presets, run_cloudy_toolkit, CloudySedKind, CloudyToolkitRequest,
};

#[test]
fn cloudy_photoionization_cooling_and_conservation() {
    for preset in cloudy_presets() {
        let resp = run_cloudy_toolkit(&preset.params);
        assert_eq!(resp.ions_at_eval.len(), 10);
        assert_eq!(resp.ion_curves.len(), 10);
        assert!(resp.cooling_curve.len() >= 25);
        assert!(resp.t_cool_myr.is_finite() && resp.t_cool_myr > 0.0);
        assert!(resp.lambda_net_eval.is_finite());

        // Per-element ion fraction sum bounds <= 1.0 + eps
        let c_sum = resp.ions_at_eval[1].fraction + resp.ions_at_eval[2].fraction;
        let si_sum = resp.ions_at_eval[3].fraction + resp.ions_at_eval[4].fraction;
        let o_sum = resp.ions_at_eval[7].fraction
            + resp.ions_at_eval[8].fraction
            + resp.ions_at_eval[9].fraction;
        assert!(c_sum <= 1.0 + 1e-9, "C sum > 1 in preset {}", preset.id);
        assert!(si_sum <= 1.0 + 1e-9, "Si sum > 1 in preset {}", preset.id);
        assert!(o_sum <= 1.0 + 1e-9, "O sum > 1 in preset {}", preset.id);
    }

    // Metallicity scaling: higher Z increases metal cooling at T = 10^5.3 K
    let low_z = run_cloudy_toolkit(&CloudyToolkitRequest {
        sed: CloudySedKind::Cie,
        log_z_sun: -2.0,
        log_t_eval: 5.3,
        ..Default::default()
    });
    let high_z = run_cloudy_toolkit(&CloudyToolkitRequest {
        sed: CloudySedKind::Cie,
        log_z_sun: 0.0,
        log_t_eval: 5.3,
        ..Default::default()
    });
    assert!(
        high_z.lambda_net_eval > low_z.lambda_net_eval * 5.0,
        "Solar Z CIE cooling at 10^5.3 K must strongly exceed 0.01 Z_sun: {} vs {}",
        high_z.lambda_net_eval,
        low_z.lambda_net_eval
    );
}
