// SPDX-License-Identifier: AGPL-3.0-only

use core::{f64::consts::FRAC_PI_2, slice};

extern "C" {
    fn sin(value: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
}

/// Tracktion passes its disjoint, writable channel buffers and a nonempty frame range.
/// The first sample uses `first_alpha` and `last_alpha` is the exclusive end.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_apply_shaped_fade(
    channels: *const *mut f32,
    channel_count: usize,
    start: usize,
    length: usize,
    first_alpha: f64,
    last_alpha: f64,
    exponent: f64,
) {
    let channels = slice::from_raw_parts(channels, channel_count);
    let delta = (last_alpha - first_alpha) / length as f64;
    for frame in 0..length {
        let alpha = (first_alpha + delta * frame as f64).clamp(0.0, 1.0);
        let base = sin(alpha * FRAC_PI_2);
        let gain = if exponent == 2.0 { base * base } else { pow(base, exponent) } as f32;
        for &channel in channels {
            *channel.add(start + frame) *= gain;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shaped_fade_processes_the_selected_frames_on_both_channels() {
        let mut left = [1.0; 6];
        let mut right = [-0.5; 6];
        let channels = [left.as_mut_ptr(), right.as_mut_ptr()];
        unsafe { soundscaper_tracktion_apply_shaped_fade(channels.as_ptr(), 2, 1, 4, 1.0, 0.0, 2.0) };
        assert_eq!([left[0], left[1], left[3], left[5]], [1.0, 1.0, 0.5, 1.0]);
        assert_eq!(right, left.map(|gain| -0.5 * gain));
    }

    #[test]
    fn arbitrary_exponent_matches_the_curve_through_a_block_boundary() {
        let mut samples = [1.0; 4];
        let channels = [samples.as_mut_ptr()];
        unsafe {
            soundscaper_tracktion_apply_shaped_fade(channels.as_ptr(), 1, 0, 2, 0.0, 0.5, 0.625);
            soundscaper_tracktion_apply_shaped_fade(channels.as_ptr(), 1, 2, 2, 0.5, 1.0, 0.625);
        }
        for (frame, sample) in samples.into_iter().enumerate() {
            let expected = (frame as f64 * FRAC_PI_2 / 4.0).sin().powf(0.625);
            assert!((f64::from(sample) - expected).abs() < 3e-8);
        }
    }
}
