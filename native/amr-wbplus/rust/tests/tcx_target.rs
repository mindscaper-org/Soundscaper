// SPDX-License-Identifier: AGPL-3.0-only

use scape_amr_wbplus::{
    spectrum::{FrameLength, PackedSpectrum},
    tcx::Target,
};

fn dc(frame: FrameLength, value: f32) -> PackedSpectrum {
    let mut values = vec![0.0; frame.transform_samples()];
    values[0] = value;
    PackedSpectrum::from_coefficients(frame, values).unwrap()
}

#[test]
fn decodes_global_gain_and_outputs_the_core_samples() {
    let mut target = Target::default();
    let frame = FrameLength::Tcx256;
    let result = target.decode(frame, &dc(frame, 2.0), 28).unwrap();
    assert_eq!(result.len(), 256);
    assert!(result.iter().all(|sample| (*sample - 2.5).abs() < 1e-5));
}

#[test]
fn overlaps_across_frame_lengths_and_clears_the_consumed_tail() {
    let mut target = Target::default();
    let first = FrameLength::Tcx1024;
    let next = FrameLength::Tcx256;
    target.decode(first, &dc(first, 1.0), 0).unwrap();
    let silent = dc(next, 0.0);
    let next_output = target.decode(next, &silent, 0).unwrap();
    assert!((next_output[0] - 0.25).abs() < 1e-5);
    assert!((next_output[64] - 0.25 * std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-5);
    assert_eq!(next_output[128], 0.0);
    assert!(
        target
            .decode(next, &silent, 0)
            .unwrap()
            .iter()
            .all(|value| *value == 0.0)
    );
}

#[test]
fn reinstates_the_windowed_acelp_zero_input_response() {
    let mut target = Target::default();
    target.after_acelp(&[1.0; 128]).unwrap();
    let frame = FrameLength::Tcx256;
    let spectrum = dc(frame, 1.0);
    assert!(target.decode(FrameLength::Tcx512, &spectrum, 0).is_err());
    assert!(target.decode(frame, &spectrum, 128).is_err());
    let output = target.decode(frame, &spectrum, 0).unwrap();
    for (index, expected) in [(0, 1.25), (63, 1.25), (96, 0.75), (128, 0.25)] {
        assert!((output[index] - expected).abs() < 1e-5);
    }
}
