// SPDX-License-Identifier: AGPL-3.0-only

use core::f64::consts::PI;

extern "C" {
    fn cos(value: f64) -> f64;
    fn sin(value: f64) -> f64;
}

pub const FACTOR: usize = 4;
const RADIUS: usize = 16;
const BASE_TAPS: usize = RADIUS * 2 + 1;
const TAPS: usize = RADIUS * 2 * FACTOR + 1;
const CHANNELS: usize = 32;

#[repr(C)]
pub struct Oversampler {
    kernel: [f64; TAPS],
    up: [[f32; BASE_TAPS]; CHANNELS],
    down: [[f32; TAPS]; CHANNELS],
    up_cursor: usize,
    down_cursor: usize,
}

impl Oversampler {
    pub fn prepare(&mut self) {
        let center = RADIUS * FACTOR;
        for (tap, value) in self.kernel.iter_mut().enumerate() {
            let x = PI * (tap as f64 - center as f64) / FACTOR as f64;
            let sinc = if tap == center { 1.0 } else { unsafe { sin(x) / x } };
            let angle = 2.0 * PI * tap as f64 / (TAPS - 1) as f64;
            *value = sinc * unsafe { 0.42 - 0.5 * cos(angle) + 0.08 * cos(2.0 * angle) };
        }
        let sum: f64 = self.kernel.iter().sum();
        self.kernel.iter_mut().for_each(|value| *value /= sum);
    }

    pub fn reset(&mut self) {
        self.up.fill([0.0; BASE_TAPS]);
        self.down.fill([0.0; TAPS]);
        self.up_cursor = 0;
        self.down_cursor = 0;
    }

    pub fn write(&mut self, samples: &[f32]) {
        for (history, &sample) in self.up.iter_mut().zip(samples) { unsafe { *history.get_unchecked_mut(self.up_cursor) = sample }; }
    }

    pub fn interpolate(&self, phase: usize, samples: &mut [f32]) {
        for (history, sample) in self.up.iter().zip(samples) {
            *sample = (convolve::<FACTOR>(history, self.up_cursor, unsafe { self.kernel.get_unchecked(phase..) }) * FACTOR as f64) as f32;
        }
    }

    pub fn lowpass(&mut self, high_rate: &[f32], base_rate: &mut [f32], emit: bool) {
        for (history, (&value, output)) in self.down.iter_mut().zip(high_rate.iter().zip(base_rate)) {
            unsafe { *history.get_unchecked_mut(self.down_cursor) = value };
            if emit { *output = convolve::<1>(history, self.down_cursor, &self.kernel) as f32; }
        }
        self.down_cursor = (self.down_cursor + 1) % TAPS;
    }

    pub fn advance(&mut self) { self.up_cursor = (self.up_cursor + 1) % BASE_TAPS; }
}

fn convolve<const STRIDE: usize>(history: &[f32], cursor: usize, kernel: &[f64]) -> f64 {
    let (oldest, newest) = unsafe { history.split_at_unchecked(cursor + 1) };
    kernel.iter().step_by(STRIDE).zip(oldest.iter().rev().chain(newest.iter().rev()))
        .map(|(&coefficient, &sample)| coefficient * f64::from(sample)).sum()
}
