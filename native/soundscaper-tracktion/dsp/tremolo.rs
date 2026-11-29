// SPDX-License-Identifier: AGPL-3.0-only

use core::f64::consts::TAU;

extern "C" {
    fn cos(value: f64) -> f64;
}

fn waveform_value(waveform: u32, phase: f64) -> f64 {
    match waveform {
        1 => 1.0 - 4.0 * (phase - 0.5).abs(),
        2 if phase < 0.995 => -1.0 + 2.0 * phase / 0.995,
        2 => 1.0 - 2.0 * (phase - 0.995) / 0.005,
        3 if phase < 0.005 => -1.0 + 2.0 * phase / 0.005,
        3 => 1.0 - 2.0 * (phase - 0.005) / 0.995,
        4 if phase < 0.005 => -1.0 + 2.0 * phase / 0.005,
        4 if phase < 0.5 => 1.0,
        4 if phase < 0.505 => 1.0 - 2.0 * (phase - 0.5) / 0.005,
        4 => -1.0,
        _ => unsafe { -cos(TAU * phase) },
    }
}

/// Advance one oscillator and apply its gain to each channel.
///
/// # Safety
/// The channel pointers refer to disjoint writable buffers covering the block.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_tremolo(
    phase: &mut f64,
    increment: f64,
    depth: f64,
    waveform: u32,
    channels: *const *mut f32,
    width: usize,
    start: usize,
    frames: usize,
) {
    let channels = core::slice::from_raw_parts(channels, width);
    for frame in start..start + frames {
        let gain = 1.0 - depth + depth * waveform_value(waveform, *phase);
        for &channel in channels {
            let sample = channel.add(frame);
            *sample = if (*sample).is_finite() { (f64::from(*sample) * gain) as f32 } else { 0.0 };
        }
        *phase += increment;
        if *phase >= 1.0 {
            *phase -= 1.0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn triangle_phase_wraps_and_shares_gain_across_calls() {
        let mut phase = 0.875;
        let mut left = [1.0; 5];
        let mut right = [-0.5; 5];
        let channels = [left.as_mut_ptr(), right.as_mut_ptr()];
        unsafe {
            soundscaper_tracktion_tremolo(&mut phase, 0.125, 0.5, 1, channels.as_ptr(), 2, 0, 2);
            soundscaper_tracktion_tremolo(&mut phase, 0.125, 0.5, 1, channels.as_ptr(), 2, 2, 3);
        }
        assert_eq!(phase, 0.5);
        assert_eq!(left, [0.25, 0.0, 0.25, 0.5, 0.75]);
        assert_eq!(right, left.map(|value| value * -0.5));
    }
}
