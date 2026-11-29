// SPDX-License-Identifier: AGPL-3.0-only

use core::slice;

extern "C" {
    fn sqrt(value: f64) -> f64;
}

fn noise_response(output: &mut [f32], mut seed: u64) -> f64 {
    let length = output.len() as f64;
    let mut power = 0.0;
    for (index, sample) in output.iter_mut().enumerate() {
        seed = (seed * 16_807) % 2_147_483_647;
        let noise = seed as f64 / 1_073_741_823.5 - 1.0;
        let envelope = 1.0 - index as f64 / length;
        *sample = (noise * (envelope * envelope)) as f32;
        let value = f64::from(*sample);
        power += value * value;
    }
    power
}

/// Runs while preparing a Tracktion graph. The caller owns two separate
/// `frames`-sample planes at the processing rate.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_room_response(left: *mut f32, right: *mut f32, frames: usize, rate: f64) {
    let left = slice::from_raw_parts_mut(left, frames);
    let right = slice::from_raw_parts_mut(right, frames);
    let power = noise_response(left, 0x1234567) + noise_response(right, 0x1234567 + 997);
    let rms = unsafe { sqrt(power / (2.0 * frames as f64)) }.max(0.000125);
    // The original desktop editor uses Chromium's -58 dB convolver calibration.
    const CALIBRATION: f64 = 0.0012589254117941673;
    let scale = (CALIBRATION * (44_100.0 / rate) / rms) as f32;
    for sample in left.iter_mut().chain(right) { *sample *= scale; }
}
