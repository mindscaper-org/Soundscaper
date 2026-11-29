/*
 * SPDX-License-Identifier: GPL-3.0-only
 * Graphic EQ interpolation adapted from Audacity 3.7.7 (5ef610ed23260d6d648175735bb16b32536eb30b).
 * EqualizationFilter.cpp and EqualizationBandSliders.cpp by Mitch Golden,
 * Vaughan Johnson, Martyn Shaw, and Paul Licameli, GPL-2.0-or-later upstream.
 * This port retains the sampled envelope from Soundscaper's GPLv3 adaptation.
 */

use core::f64::consts::PI;

pub const BANDS: usize = 31;
const POINTS: usize = 180;
const FREQUENCIES: [f64; BANDS] = [
    20., 25., 31., 40., 50., 63., 80., 100., 125., 160., 200., 250., 315., 400., 500., 630.,
    800., 1_000., 1_250., 1_600., 2_000., 2_500., 3_150., 4_000., 5_000., 6_300., 8_000.,
    10_000., 12_500., 16_000., 20_000.,
];

extern "C" {
    fn cos(angle: f64) -> f64;
    fn log10(value: f64) -> f64;
}

pub struct GraphicEnvelope {
    positions: [f64; POINTS + 1],
    gains: [f64; POINTS + 1],
    count: usize,
    log_span: f64,
}

impl GraphicEnvelope {
    pub fn new(nyquist: f64, gains: &[f64; BANDS], interpolation: usize) -> Self {
        let log_floor = unsafe { log10(20.0) };
        let log_span = unsafe { log10(nyquist) } - log_floor;
        let count = FREQUENCIES.partition_point(|&frequency| frequency <= nyquist);
        let mut band_positions = [0.0; BANDS + 1];
        let mut band_gains = [0.0; BANDS + 1];
        for ((position, output), (&frequency, &gain)) in band_positions.iter_mut().zip(&mut band_gains)
            .zip(FREQUENCIES.iter().zip(gains)).take(count) {
            *position = if frequency == 20.0 { 0.0 } else { (unsafe { log10(frequency) } - log_floor) / log_span };
            *output = gain;
        }

        let mut envelope = Self {
            positions: [0.0; POINTS + 1], gains: [0.0; POINTS + 1], count: 0, log_span,
        };
        if interpolation == 2 {
            let mut count = count;
            if at(&band_positions, count - 1) < 1.0 - 1e-12 {
                // The audible band count cannot exceed BANDS. One extra slot holds Nyquist.
                unsafe {
                    *band_positions.get_unchecked_mut(count) = 1.0;
                    *band_gains.get_unchecked_mut(count) = at(&band_gains, count - 1);
                }
                count += 1;
            }
            let x = unsafe { band_positions.get_unchecked(..count) };
            let y = unsafe { band_gains.get_unchecked(..count) };
            let second = natural_cubic_derivatives(x, y);
            let mut position = 0.0;
            // Retain the final sample just below 1 produced by the double-precision increment.
            while position < 1.0 {
                envelope.push(position, cubic(position, x, y, &second));
                position += 1.0 / POINTS as f64;
            }
        } else {
            let x = unsafe { band_positions.get_unchecked(..count) };
            let y = unsafe { band_gains.get_unchecked(..count) };
            for index in 0..POINTS {
                let position = index as f64 / (POINTS - 1) as f64;
                let gain = if interpolation == 1 { cosine(position, x, y) } else { bspline(position, x, y) };
                envelope.push(position, gain);
            }
        }
        envelope
    }

    fn push(&mut self, position: f64, gain: f64) {
        if let (Some(x), Some(y)) = (self.positions.get_mut(self.count), self.gains.get_mut(self.count)) {
            *x = position;
            *y = gain;
            self.count += 1;
        }
    }

    pub fn gain(&self, frequency: f64) -> f64 {
        let position = if frequency <= 20.0 { 0.0 }
            else { ((unsafe { log10(frequency) - log10(20.0) }) / self.log_span).min(1.0) };
        let x = unsafe { self.positions.get_unchecked(..self.count) };
        let y = unsafe { self.gains.get_unchecked(..self.count) };
        if position >= at(x, x.len() - 1) { return at(y, y.len() - 1); }
        let left = interval(x, position);
        let amount = (position - at(x, left)) / (at(x, left + 1) - at(x, left));
        at(y, left) + (at(y, left + 1) - at(y, left)) * amount
    }
}

fn at(values: &[f64], index: usize) -> f64 { values.get(index).copied().unwrap_or_default() }

fn interval(x: &[f64], position: f64) -> usize {
    x.partition_point(|&point| point <= position).saturating_sub(1).min(x.len() - 2)
}

fn cosine(position: f64, x: &[f64], y: &[f64]) -> f64 {
    let last = x.len() - 1;
    if position > at(x, last) {
        let span = at(x, last) - at(x, last - 1);
        let distance = position - at(x, last);
        return if distance < span { at(y, last) * (1.0 + unsafe { cos(PI * distance / span) }) / 2.0 } else { 0.0 };
    }
    if position == at(x, last) { return at(y, last); }
    let left = interval(x, position);
    let amount = (position - at(x, left)) / (at(x, left + 1) - at(x, left));
    let weight = (1.0 + unsafe { cos(PI * amount) }) / 2.0;
    at(y, left) * weight + at(y, left + 1) * (1.0 - weight)
}

fn square(value: f64) -> f64 { value * value }

fn bspline(position: f64, x: &[f64], y: &[f64]) -> f64 {
    let last = x.len() - 1;
    if position > at(x, last) {
        let amount = (position - at(x, last)) / (at(x, last) - at(x, last - 1));
        if amount > 1.5 { return 0.0; }
        if amount > 0.5 { return at(y, last) * square(amount - 1.5) / 2.0; }
        return at(y, last) * (0.75 - square(amount)) + at(y, last - 1) * square(amount - 0.5) / 2.0;
    }
    let left = interval(x, position);
    let amount = (position - at(x, left)) / (at(x, left + 1) - at(x, left));
    if amount < 0.5 {
        let mut value = at(y, left) * (0.75 - square(amount)) + at(y, left + 1) * square(amount + 0.5) / 2.0;
        if left > 0 { value += at(y, left - 1) * square(amount - 0.5) / 2.0; }
        return value;
    }
    let mut value = at(y, left) * square(amount - 1.5) / 2.0 + at(y, left + 1) * (0.75 - square(1.0 - amount));
    if left + 2 <= last { value += at(y, left + 2) * square(amount - 0.5) / 2.0; }
    value
}

fn natural_cubic_derivatives(x: &[f64], y: &[f64]) -> [f64; BANDS + 1] {
    let mut second = [0.0; BANDS + 1];
    let mut work = [0.0; BANDS + 1];
    for index in 1..x.len() - 1 {
        let span = at(x, index + 1) - at(x, index - 1);
        let sigma = (at(x, index) - at(x, index - 1)) / span;
        let divisor = sigma * at(&second, index - 1) + 2.0;
        let slopes = (at(y, index + 1) - at(y, index)) / (at(x, index + 1) - at(x, index))
            - (at(y, index) - at(y, index - 1)) / (at(x, index) - at(x, index - 1));
        unsafe {
            *second.get_unchecked_mut(index) = (sigma - 1.0) / divisor;
            *work.get_unchecked_mut(index) = (6.0 * slopes / span - sigma * at(&work, index - 1)) / divisor;
        }
    }
    for index in (0..x.len() - 1).rev() {
        unsafe { *second.get_unchecked_mut(index) = at(&second, index) * at(&second, index + 1) + at(&work, index); }
    }
    second
}

fn cubic(position: f64, x: &[f64], y: &[f64], second: &[f64]) -> f64 {
    let left = interval(x, position);
    let width = at(x, left + 1) - at(x, left);
    let a = (at(x, left + 1) - position) / width;
    let b = (position - at(x, left)) / width;
    a * at(y, left) + b * at(y, left + 1)
        + ((a * a * a - a) * at(second, left) + (b * b * b - b) * at(second, left + 1)) * width * width / 6.0
}
