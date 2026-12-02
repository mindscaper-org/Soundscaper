// SPDX-License-Identifier: AGPL-3.0-only

use scape_amr_wbplus::synthesis::{Error, Predictor, Synthesis, interpolate};

fn uniform_isp(reflection: f64) -> [f64; 16] {
    std::array::from_fn(|index| {
        if index == 15 {
            reflection
        } else {
            (std::f64::consts::PI * (index + 1) as f64 / 16.0).cos()
        }
    })
}

#[test]
fn derives_the_predictor_and_preserves_history_between_subframes() {
    let predictor = Predictor::from_isp(uniform_isp(0.5)).unwrap();
    let coefficients = predictor.coefficients();
    assert!(coefficients[..15].iter().all(|value| value.abs() < 1e-10));
    assert_eq!(coefficients[15], 0.5);

    let mut synth = Synthesis::default();
    let mut excitation = [0.0; 64];
    excitation[63] = 4.0;
    assert_eq!(synth.apply(&predictor, &excitation).unwrap()[63], 4.0);
    let tail = synth.apply(&predictor, &[0.0; 64]).unwrap();
    for (index, expected) in [(15, -2.0), (31, 1.0), (47, -0.5), (63, 0.25)] {
        assert!((tail[index] - expected).abs() < 1e-10);
    }
}

#[test]
fn interpolates_four_subframes_without_lagging_the_last_one() {
    let previous = uniform_isp(0.0);
    let current = uniform_isp(0.5);
    let predictors = interpolate::<4>(previous, current).unwrap();
    assert_eq!(
        predictors.map(|p| p.coefficients()[15]),
        [0.125, 0.25, 0.375, 0.5]
    );
}

#[test]
fn rejects_unordered_roots_and_leaves_history_intact_after_invalid_input() {
    let mut invalid = uniform_isp(0.0);
    invalid.swap(0, 1);
    assert!(matches!(
        Predictor::from_isp(invalid),
        Err(Error::InvalidIsp)
    ));
    let predictor = Predictor::from_isp(uniform_isp(0.5)).unwrap();
    let mut synth = Synthesis::default();
    let mut input = [0.0; 64];
    input[63] = 4.0;
    synth.apply(&predictor, &input).unwrap();
    input[62] = f64::NAN;
    assert!(matches!(
        synth.apply(&predictor, &input),
        Err(Error::NonFiniteSample)
    ));
    let tail = synth.apply(&predictor, &[0.0; 64]).unwrap();
    assert!((tail[15] + 2.0).abs() < 1e-10);
}
