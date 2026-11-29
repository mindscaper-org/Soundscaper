// SPDX-License-Identifier: AGPL-3.0-only

use core::slice;

/// Tracktion supplies a bounded PCM window, including the adjacent sample
/// when available, and a disjoint writable destination for this block.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_resample_warp(
    destination: *mut f32,
    source: *const f32,
    source_length: usize,
    frames: usize,
    phase: f64,
    step: f64,
    gain: f32,
) {
    let source = slice::from_raw_parts(source, source_length);
    let last = source_length - 1;
    for (frame, sample) in slice::from_raw_parts_mut(destination, frames).iter_mut().enumerate() {
        let position = phase + frame as f64 * step;
        let base = position as usize;
        let left = base.min(last);
        let right = (left + 1).min(last);
        let a = f64::from(*source.get_unchecked(left));
        let b = f64::from(*source.get_unchecked(right));
        *sample += (a + (b - a) * (position - base as f64)) as f32 * gain;
    }
}

/// Read a complete source period and interpolate across its wrap point.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_resample_period(
    destination: *mut f32,
    source: *const f32,
    source_length: usize,
    frames: usize,
    phase: f64,
    step: f64,
    gain: f32,
) {
    if source_length == 0 {
        return;
    }
    let source = slice::from_raw_parts(source, source_length);
    let destination = slice::from_raw_parts_mut(destination, frames);
    if let [value] = source {
        for sample in destination {
            *sample += *value * gain;
        }
        return;
    }
    for (frame, sample) in destination.iter_mut().enumerate() {
        let position = phase + frame as f64 * step;
        let base = position as usize;
        let left = base % source_length;
        let right = if left + 1 == source_length { 0 } else { left + 1 };
        let a = f64::from(*source.get_unchecked(left));
        let b = f64::from(*source.get_unchecked(right));
        *sample += (a + (b - a) * (position - base as f64)) as f32 * gain;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fractional_positions_interpolate_and_the_last_sample_is_held() {
        let source = [0.0, 0.75, -0.5, 0.25];
        let mut output = [0.0; 4];
        unsafe { soundscaper_tracktion_resample_warp(output.as_mut_ptr(), source.as_ptr(), 4, 4, 0.5, 1.25, 0.5) };
        assert_eq!(output, [0.1875, -0.09375, 0.125, 0.125]);
    }

    #[test]
    fn fractional_period_wraps_and_a_single_sample_repeats() {
        let mut output = [0.0; 4];
        let period = [0.0, 0.5, 1.0];
        unsafe { soundscaper_tracktion_resample_period(output.as_mut_ptr(), period.as_ptr(), 3, 4, 2.5, 1.25, 1.0) };
        assert_eq!(output, [0.5, 0.375, 1.0, 0.125]);
        let steady = [0.25];
        unsafe { soundscaper_tracktion_resample_period(output.as_mut_ptr(), steady.as_ptr(), 1, 4, 0.0, 20.0, 2.0) };
        assert_eq!(output, [1.0, 0.875, 1.5, 0.625]);
    }
}
