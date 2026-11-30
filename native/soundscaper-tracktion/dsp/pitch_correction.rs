// SPDX-License-Identifier: AGPL-3.0-only

use core::slice;

const MAXIMUM_LAG: usize = 247;
const MAXIMUM_WINDOW: usize = 2 * MAXIMUM_LAG;

/// YIN-style period measurement of the strongest channel, with a box filter
/// ahead of decimation. All channels use the same estimate in the pitch stage.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_detect_pitch(planes: *const f32, width: usize,
    capacity: usize, write: usize, rate: f64, stride: usize, lag_limit: usize) -> f64 {
    if capacity == 0 || stride == 0 || !(3..=MAXIMUM_LAG).contains(&lag_limit) { return 0.0; }
    let size = 2 * lag_limit;
    if size.saturating_mul(stride) > capacity || write >= capacity { return 0.0; }
    let start = (write + capacity + 1 - size * stride) % capacity;
    let planes = unsafe { slice::from_raw_parts(planes, width * capacity) };
    let mut samples = [0.0; MAXIMUM_WINDOW];
    let mut candidate = [0.0; MAXIMUM_WINDOW];
    let mut strongest = 0.0;
    for plane in planes.chunks_exact(capacity) {
        let mut slot = start;
        let mut mean = 0.0;
        for value in candidate.iter_mut().take(size) {
            let mut sum = 0.0;
            for _ in 0..stride {
                sum += f64::from(unsafe { *plane.get_unchecked(slot) });
                slot += 1;
                if slot == capacity { slot = 0; }
            }
            *value = sum / stride as f64;
            mean += *value;
        }
        mean /= size as f64;
        let mut energy = 0.0;
        for value in candidate.iter_mut().take(size) {
            *value -= mean;
            energy += *value * *value;
        }
        if energy > strongest {
            strongest = energy;
            samples.copy_from_slice(&candidate);
        }
    }
    if strongest / (size as f64) < 1e-5 { return 0.0; }
    frequency(&samples, lag_limit, rate / stride as f64)
}

fn frequency(samples: &[f64; MAXIMUM_WINDOW], maximum: usize, rate: f64) -> f64 {
    let mut difference = [0.0; MAXIMUM_LAG + 1];
    let mut raw = [0.0; MAXIMUM_LAG + 1];
    let mut cumulative = 0.0;
    for (index, (value, raw_value)) in difference.iter_mut().zip(&mut raw).enumerate().take(maximum + 1).skip(1) {
        let mut sum = 0.0;
        for (left, right) in samples.iter().zip(samples.iter().skip(index)).take(maximum) {
            let delta = left - right;
            sum += delta * delta;
        }
        cumulative += sum;
        *raw_value = sum;
        *value = if cumulative > 0.0 { sum * index as f64 / cumulative } else { 1.0 };
    }
    // Test the shortest periods first so tones above 1,500 Hz do not alias
    // to in-range subharmonics. Each interpolation has both neighboring lags.
    let mut lag = 2;
    while lag < maximum {
        if unsafe { *difference.get_unchecked(lag) } < 0.15 {
            while lag < maximum - 1 && unsafe { difference.get_unchecked(lag + 1) < difference.get_unchecked(lag) } {
                lag += 1;
            }
            let (left, centre, right) = unsafe { (*raw.get_unchecked(lag - 1), *raw.get_unchecked(lag), *raw.get_unchecked(lag + 1)) };
            let curvature = left - 2.0 * centre + right;
            let fraction = if curvature > 0.0 { (0.5 * (left - right) / curvature).clamp(-0.5, 0.5) } else { 0.0 };
            let result = rate / (lag as f64 + fraction);
            return if (65.0..=1_500.0).contains(&result) { result } else { 0.0 };
        }
        lag += 1;
    }
    0.0
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_pitch_scale(midi: f64, root: i32, scale: usize) -> f64 {
    let classes = match scale {
        1 => 0b101010110101,
        2 => 0b010110101101,
        _ => 0b111111111111,
    };
    let floor = midi as i32;
    let last = if midi == f64::from(floor) { floor + 2 } else { floor + 3 };
    let mut nearest = 0.0;
    let mut distance = f64::INFINITY;
    for note in (floor - 2)..=last {
        let class = (note - root + 12) % 12;
        if classes & (1 << class) == 0 { continue; }
        let delta = (f64::from(note) - midi).abs();
        if delta < distance {
            nearest = f64::from(note);
            distance = delta;
        }
    }
    nearest
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stereo_does_not_cancel_and_high_tones_do_not_alias() {
        const RATE: f64 = 48_000.0;
        const STRIDE: usize = 6;
        const LIMIT: usize = 124;
        const CAPACITY: usize = 4096;
        let mut stereo = [0.0; CAPACITY * 2];
        for (frequency, expected) in [(449.0, 449.0), (1_725.0, 0.0)] {
            for frame in 0..CAPACITY {
                let value = (0.35 * (core::f64::consts::TAU * frame as f64 * frequency / RATE).sin()) as f32;
                stereo[frame] = value;
                stereo[frame + CAPACITY] = -value;
            }
            let measured = unsafe { soundscaper_tracktion_detect_pitch(stereo.as_ptr(), 2, CAPACITY, CAPACITY - 1, RATE, STRIDE, LIMIT) };
            assert!((measured - expected).abs() < 0.3, "{measured} for {frequency}");
        }
    }

    #[test]
    fn musically_equal_distances_select_the_lower_note() {
        assert_eq!(soundscaper_tracktion_pitch_scale(69.5, 0, 0), 69.0);
        assert_eq!(soundscaper_tracktion_pitch_scale(68.7, 0, 1), 69.0);
        assert_eq!(soundscaper_tracktion_pitch_scale(68.7, 0, 2), 68.0);
    }
}
