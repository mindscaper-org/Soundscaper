// SPDX-License-Identifier: AGPL-3.0-only

use scape_amr_wbplus::lattice::{contains, nearest};
use scape_amr_wbplus::spectrum::{FrameLength, PackedSpectrum};

#[test]
fn rounds_to_the_closest_parity_coset() {
    let point = nearest([1.13, 0.94, 1.04, 0.97, -0.88, 1.02, -1.02, 0.93]).unwrap();
    assert_eq!(point, [1, 1, 1, 1, -1, 1, -1, 1]);
    let point = nearest([1.15, 0.08, 0.10, 0.96, 0.0, 0.0, 0.0, 0.0]).unwrap();
    assert_eq!(point, [2, 0, 0, 2, 0, 0, 0, 0]);
    assert!(contains(&point));
    assert!(!contains(&[2, 0, 0, 0, 0, 0, 0, 0]));
    assert!(nearest([f32::NAN; 8]).is_none());
}

#[test]
fn flat_dc_and_zeroed_nyquist_in_all_tcx_transforms() {
    for frame in [
        FrameLength::Tcx256,
        FrameLength::Tcx512,
        FrameLength::Tcx1024,
    ] {
        let input = vec![0.25; frame.transform_samples()];
        let spectrum = PackedSpectrum::forward(frame, &input).unwrap();
        assert!((spectrum.coefficients()[0] - 0.25 * input.len() as f32).abs() < 0.001);
        assert_eq!(spectrum.coefficients()[1], 0.0);
        assert!(
            spectrum
                .inverse()
                .into_iter()
                .zip(&input)
                .all(|(a, b)| (a - b).abs() < 1e-5)
        );

        let nyquist = (0..input.len())
            .map(|i| if i % 2 == 0 { 0.5 } else { -0.5 })
            .collect::<Vec<_>>();
        let restored = PackedSpectrum::forward(frame, &nyquist).unwrap().inverse();
        assert!(restored.iter().all(|sample| sample.abs() < 1e-5));
    }
}

#[test]
fn mixed_radix_transform_reconstructs_nontrivial_complex_bins() {
    for frame in [
        FrameLength::Tcx256,
        FrameLength::Tcx512,
        FrameLength::Tcx1024,
    ] {
        let n = frame.transform_samples();
        let wave = (0..n)
            .map(|i| {
                let time = std::f32::consts::TAU * i as f32 / n as f32;
                0.6 * (7.0 * time).sin() + 0.2 * (13.0 * time).cos()
            })
            .collect::<Vec<_>>();
        let packed = PackedSpectrum::forward(frame, &wave).unwrap();
        assert!((packed.coefficients()[2 * 7 + 1] + n as f32 * 0.3).abs() < 0.002);
        assert!((packed.coefficients()[2 * 13] - n as f32 * 0.1).abs() < 0.002);
        for (original, rebuilt) in wave.iter().zip(packed.inverse()) {
            assert!((*original - rebuilt).abs() < 1e-5);
        }
    }
}
