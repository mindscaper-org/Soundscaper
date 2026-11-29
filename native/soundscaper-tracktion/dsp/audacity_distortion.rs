/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Adapted from Audacity 3.7.7 DistortionBase.cpp by Steve Daulton and
 * Dominic Mazzoni, commit 5ef610ed23260d6d648175735bb16b32536eb30b,
 * and its Soundscaper port in distortion-table.js. See THIRD_PARTY_LICENSES.md.
 */

use core::f64::consts::{FRAC_PI_2, LN_10, PI};

extern "C" {
    fn exp(value: f64) -> f64;
    fn log(value: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
    fn sin(value: f64) -> f64;
    fn sqrt(value: f64) -> f64;
    fn tanh(value: f64) -> f64;
}

const STEPS: usize = 1024;
const SIZE: usize = STEPS * 2 + 1;

#[repr(C)]
pub struct DistortionSettings {
    threshold_db: f64, noise_floor_db: f64, amount: f64, level: f64,
    mode: u32, repeats: u32,
}

#[repr(C)]
pub struct DistortionCurve {
    table: [f64; SIZE],
    input_gain: f64,
    wet_gain: f64,
    dry_gain: f64,
}

#[repr(C)]
pub struct DcHistory {
    sum: f64,
    size: usize,
    position: usize,
}

fn linear(db: f64) -> f64 { unsafe { exp(LN_10 * db / 20.0) } }

fn positive_half(table: &mut [f64; SIZE], mut shape: impl FnMut(f64) -> f64) {
    let (negative, positive) = table.split_at_mut(STEPS);
    for (index, output) in positive.iter_mut().enumerate() {
        *output = shape(index as f64 / STEPS as f64);
    }
    for (output, input) in negative.iter_mut().zip(positive.iter().rev()) {
        *output = -*input;
    }
}

fn iterated_curve(amount: f64, mut value: f64, shape: impl Fn(f64) -> f64) -> f64 {
    let count = (amount / 20.0) as u32;
    for _ in 0..count {
        value = shape(value);
    }
    value + (shape(value) - value) * (amount / 20.0 - f64::from(count))
}

fn cubic_table(table: &mut [f64; SIZE], settings: &DistortionSettings) {
    let amount = settings.amount * unsafe { sqrt(3.0) } / 100.0;
    if amount == 0.0 {
        positive_half(table, |value| value);
        return;
    }
    let shape = |value: f64| value - unsafe { pow(value, 3.0) } / 3.0;
    let gain = 1.0 / shape(amount.min(1.0));
    let mut value = -amount;
    for output in table {
        let mut shaped = gain * shape(value);
        for _ in 0..settings.repeats {
            shaped = gain * shape(shaped * amount);
        }
        *output = shaped;
        value += amount / STEPS as f64;
    }
}

fn leveller_table(table: &mut [f64; SIZE], settings: &DistortionSettings) {
    let limits = [0.0001, linear(settings.noise_floor_db), 0.1, 0.3, 0.5, 1.0];
    let factors = [0.8, 1.0, 1.2, 1.2, 1.0, 0.8];
    let mut offset = 0.0;
    let sections = core::array::from_fn::<_, 6, _>(|index| {
        let (limit, factor) = (limits[index], factors[index]);
        let section = (limit, factor, offset);
        if let Some(next) = factors.get(index + 1) {
            offset += limit * (factor - next);
        }
        section
    });
    let section = |value| sections.iter().copied().find(|&(limit, _, _)| value < limit)
        .unwrap_or(sections[5]);
    let fraction = settings.amount / 100.0;
    positive_half(table, |mut value| {
        for _ in 0..settings.repeats {
            let (_, factor, offset) = section(value);
            value = value * factor + offset;
        }
        if fraction > 0.001 {
            let (_, factor, offset) = section(value);
            value += fraction * (value * (factor - 1.0) + offset);
        }
        value
    });
}

/// Prepare once on the message thread. Channels share an immutable curve.
#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_distortion(curve: &mut DistortionCurve, settings: &DistortionSettings) {
    let table = &mut curve.table;
    let amount = settings.amount;
    let p1 = amount / 100.0;
    let p2 = settings.level / 100.0;
    curve.input_gain = 1.0;
    curve.wet_gain = 1.0;
    curve.dry_gain = 0.0;
    match settings.mode {
        0 | 10 => {
            let threshold = linear(settings.threshold_db);
            positive_half(table, |value| value.min(threshold));
            if settings.mode == 0 {
                curve.input_gain = 1.0 + p1;
                curve.wet_gain = (1.0 - p2) + (1.0 / threshold) * p2;
            } else {
                curve.wet_gain = p1 - p2;
                curve.dry_gain = p2;
            }
        }
        1 => {
            let threshold = linear(settings.threshold_db);
            let shape = unsafe { pow(2.0, 7.0 * amount / 100.0) };
            let soft_clip = |value| f64::from((threshold
                + (unsafe { exp(shape * (threshold - value)) } - 1.0) / -shape) as f32);
            positive_half(table, |value| if value < threshold { value } else { soft_clip(value) });
            curve.wet_gain = (1.0 - p2) + (1.0 / soft_clip(1.0)) * p2;
        }
        2 => {
            positive_half(table, |value| iterated_curve(amount, value, |x| unsafe { sin(x * FRAC_PI_2) }));
            curve.wet_gain = p2;
        }
        3 => {
            let amount = linear(-amount).min(0.999);
            let scale = -1.0 / (1.0 - amount);
            let logarithm = unsafe { log(amount) };
            positive_half(table, |value| scale * (unsafe { exp(value * logarithm) } - 1.0));
            curve.wet_gain = p2;
        }
        4 => {
            let logarithm = unsafe { log(1.0 + amount) };
            positive_half(table, |value| if amount == 0.0 { value }
                else { unsafe { log(1.0 + amount * value) / logarithm } });
            curve.wet_gain = p2;
        }
        5 => {
            cubic_table(table, settings);
            curve.wet_gain = p2;
        }
        6 => {
            let amount = -p1;
            let shape = settings.level.max(0.001) / 10.0;
            let normalization = amount / unsafe { tanh(shape) };
            for (index, output) in table.iter_mut().enumerate() {
                let value = index as f64 / STEPS as f64 - 1.0;
                *output = (1.0 + amount) * value - value * normalization * unsafe { tanh(shape * value) };
            }
        }
        7 => {
            positive_half(table, |value| iterated_curve(amount, value, |x| unsafe {
                (1.0 + sin(x * PI - FRAC_PI_2)) / 2.0
            }));
            curve.wet_gain = p2;
        }
        8 => leveller_table(table, settings),
        9 => {
            let negative_gain = 1.0 - amount / 50.0;
            for (index, output) in table.iter_mut().enumerate() {
                let value = index as f64 / STEPS as f64 - 1.0;
                *output = if index < STEPS { value * negative_gain } else { value };
            }
        }
        _ => table.fill(0.0),
    }
}

impl DistortionCurve {
    fn shape(&self, sample: f32) -> f32 {
        let dry = if sample.is_finite() { f64::from(sample) } else { 0.0 };
        let input = (dry * self.input_gain) as f32;
        let index = ((f64::from(input) * STEPS as f64 + STEPS as f64) as usize).min(SIZE - 2);
        let offset = (f64::from(1.0 + input) * STEPS as f64 - index as f64).clamp(0.0, 1.0);
        let (start, end) = unsafe { (*self.table.get_unchecked(index), *self.table.get_unchecked(index + 1)) };
        let shaped = (start + (end - start) * offset) as f32;
        (f64::from(shaped) * self.wet_gain + dry * self.dry_gain) as f32
    }
}

impl DcHistory {
    unsafe fn filter(&mut self, sample: f32, ring: *mut f32, window: usize) -> f32 {
        let previous = ring.add(self.position);
        self.sum += f64::from(sample);
        if self.size < window {
            self.size += 1;
        } else {
            self.sum -= f64::from(*previous);
        }
        *previous = sample;
        self.position += 1;
        if self.position == window {
            self.position = 0;
        }
        (f64::from(sample) - self.sum / self.size as f64) as f32
    }
}

/// Channels are disjoint and cover start + frames samples. If enabled, DC
/// blocking has one history and `window` ring samples per channel.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_distortion(curve: &DistortionCurve, channels: *const *mut f32,
    width: usize, start: usize, frames: usize, history: *mut DcHistory, rings: *mut f32, window: usize) {
    for (index, &channel) in core::slice::from_raw_parts(channels, width).iter().enumerate() {
        let samples = core::slice::from_raw_parts_mut(channel.add(start), frames);
        if window == 0 {
            for sample in samples { *sample = curve.shape(*sample); }
        } else {
            let history = &mut *history.add(index);
            let ring = rings.add(index * window);
            for sample in samples { *sample = history.filter(curve.shape(*sample), ring, window); }
        }
    }
}
