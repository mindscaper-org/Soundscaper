// SPDX-License-Identifier: AGPL-3.0-only

use core::f64::consts::PI;

extern "C" {
    fn exp(value: f64) -> f64;
    fn log10(value: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
    fn tan(value: f64) -> f64;
}

const CHANNELS: usize = 32;

fn decibels(value: f64) -> f64 { unsafe { pow(10.0, value / 20.0) } }
fn smoothing(rate: f64, seconds: f64) -> f64 { unsafe { exp(-1.0 / (rate * seconds)) } }
fn input(value: f32) -> f64 { if value.is_finite() { f64::from(value) } else { 0.0 } }

#[repr(C)]
pub struct Crossover {
    coefficient: f64,
    target: f64,
    smoothing: f64,
}

impl Crossover {
    fn configure(&mut self, rate: f64, frequency: f64) {
        let cutoff = if frequency < rate / 2.0 { frequency } else { rate * 0.45 };
        let tangent = unsafe { tan(PI * cutoff / rate) };
        self.target = tangent / (1.0 + tangent);
        self.smoothing = 1.0 - smoothing(rate, 0.005);
    }

    fn reset(&mut self) { self.coefficient = self.target; }

    fn tick(&mut self) -> (f64, f64) {
        self.coefficient += self.smoothing * (self.target - self.coefficient);
        (self.coefficient, 1.0 - 2.0 * self.coefficient)
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct CrossoverHistory { previous: f64, state: f64 }

impl CrossoverHistory {
    fn low(&mut self, input: f64, (coefficient, feedback): (f64, f64)) -> f64 {
        let result = coefficient * (input + self.previous) + feedback * self.state;
        *self = Self { previous: input, state: result };
        result
    }
}

#[repr(C)]
pub struct Compressor {
    energy: f64,
    reduction: f64,
    detector: f64,
    threshold: f64,
    knee_floor: f64,
    slope: f64,
    attack: f64,
    release: f64,
    maximum: f64,
}

impl Compressor {
    fn configure(&mut self, rate: f64, threshold: f64, ratio: f64, attack: f64, release: f64, maximum: f64) {
        self.detector = smoothing(rate, 0.001);
        self.threshold = threshold;
        self.knee_floor = unsafe { pow(10.0, (threshold - 3.0) / 10.0) };
        self.slope = 1.0 - 1.0 / ratio;
        self.attack = smoothing(rate, attack);
        self.release = smoothing(rate, release);
        self.maximum = maximum;
        if ratio == 1.0 || maximum == 0.0 {
            self.reduction = 0.0;
        }
    }

    fn reset(&mut self) { self.energy = 0.0; self.reduction = 0.0; }

    fn gain(&mut self, power: f64) -> f64 {
        self.energy = self.detector * self.energy + (1.0 - self.detector) * power;
        if self.slope == 0.0 || self.maximum == 0.0 {
            return 1.0;
        }
        let knee = if self.energy <= self.knee_floor { 0.0 } else {
            let over = 10.0 * unsafe { log10(self.energy) } - self.threshold;
            if over >= 3.0 { over } else { (over + 3.0) * (over + 3.0) / 12.0 }
        };
        let target = self.maximum.min(knee * self.slope);
        let coefficient = if target > self.reduction { self.attack } else { self.release };
        self.reduction = coefficient * self.reduction + (1.0 - coefficient) * target;
        if self.reduction == 0.0 { 1.0 } else { decibels(-self.reduction.min(self.maximum)) }
    }
}

#[repr(C)]
pub struct DeesserSettings { frequency: f64, threshold: f64, reduction: f64, attack: f64, release: f64 }

#[repr(C)]
pub struct Deesser {
    crossover: Crossover,
    compressor: Compressor,
    history: [[CrossoverHistory; 2]; CHANNELS],
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_deesser(state: &mut Deesser, rate: f64, settings: &DeesserSettings) {
    state.crossover.configure(rate, settings.frequency);
    state.compressor.configure(rate, settings.threshold, 6.0, settings.attack, settings.release, settings.reduction);
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_deesser(state: &mut Deesser) {
    state.crossover.reset();
    state.compressor.reset();
    state.history.fill([CrossoverHistory::default(); 2]);
}

/// Each plane covers the given in-place sample range. The detector links the strongest channel.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_deesser(state: &mut Deesser, channels: *const *mut f32,
    width: usize, start: usize, frames: usize) {
    let channels = core::slice::from_raw_parts(channels, width.min(CHANNELS));
    let mut bands = [[0.0; 2]; CHANNELS];
    for frame in start..start + frames {
        let coefficients = state.crossover.tick();
        let mut power: f64 = 0.0;
        for ((&channel, [programme, detector]), [dry, high]) in channels.iter().zip(&mut state.history).zip(&mut bands) {
            *dry = input(*channel.add(frame));
            *high = *dry - programme.low(*dry, coefficients);
            let detected = *high - detector.low(*high, coefficients);
            power = power.max(detected * detected);
        }
        let delta = state.compressor.gain(power) - 1.0;
        for (&channel, [dry, high]) in channels.iter().zip(&bands) {
            *channel.add(frame) = (dry + high * delta) as f32;
        }
    }
}

#[repr(C)]
pub struct BandSettings { threshold: f64, ratio: f64, makeup: f64 }

#[repr(C)]
pub struct MultibandSettings {
    lower: f64, upper: f64, attack: f64, release: f64,
    bands: [BandSettings; 3],
}

#[repr(C)]
pub struct Multiband {
    lower: Crossover,
    upper: Crossover,
    compressors: [Compressor; 3],
    history: [[CrossoverHistory; 2]; CHANNELS],
    makeup: [f64; 3],
    target_makeup: [f64; 3],
    smoothing: f64,
}

#[repr(C)]
pub struct DynamicsPeaks { pub input: f64, pub output: f64, pub reduction_db: f64 }

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_multiband(state: &mut Multiband, rate: f64, settings: &MultibandSettings) {
    state.lower.configure(rate, settings.lower);
    state.upper.configure(rate, settings.upper);
    state.smoothing = 1.0 - smoothing(rate, 0.005);
    for ((compressor, target_makeup), band) in state.compressors.iter_mut().zip(&mut state.target_makeup).zip(&settings.bands) {
        compressor.configure(rate, band.threshold, band.ratio, settings.attack, settings.release, 60.0);
        *target_makeup = decibels(band.makeup);
    }
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_multiband(state: &mut Multiband) {
    state.lower.reset();
    state.upper.reset();
    state.compressors.iter_mut().for_each(Compressor::reset);
    state.history.fill([CrossoverHistory::default(); 2]);
    state.makeup = state.target_makeup;
}

/// Each plane covers the given in-place sample range. A null meter keeps analysis out of the sample loop.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_multiband(state: &mut Multiband, channels: *const *mut f32,
    width: usize, start: usize, frames: usize, peaks: *mut DynamicsPeaks) {
    let channels = core::slice::from_raw_parts(channels, width.min(CHANNELS));
    if let Some(peaks) = peaks.as_mut() {
        process_multiband::<true>(state, channels, start, frames, peaks);
    } else {
        let mut unused = DynamicsPeaks { input: 0.0, output: 0.0, reduction_db: 0.0 };
        process_multiband::<false>(state, channels, start, frames, &mut unused);
    }
}

unsafe fn process_multiband<const METER: bool>(state: &mut Multiband, channels: &[*mut f32], start: usize, frames: usize,
    peaks: &mut DynamicsPeaks) {
    let mut bands = [[0.0; 4]; CHANNELS];
    let mut minimum_gain = 1.0_f64;
    for frame in start..start + frames {
        let lower = state.lower.tick();
        let upper = state.upper.tick();
        let mut power = [0.0_f64; 3];
        for ((&channel, [below, above]), [dry, low, mid, high]) in channels.iter().zip(&mut state.history).zip(&mut bands) {
            *dry = input(*channel.add(frame));
            *low = below.low(*dry, lower);
            let low_mid = above.low(*dry, upper);
            *mid = low_mid - *low;
            *high = *dry - low_mid;
            let [low_power, mid_power, high_power] = &mut power;
            *low_power = low_power.max(*low * *low);
            *mid_power = mid_power.max(*mid * *mid);
            *high_power = high_power.max(*high * *high);
            if METER { peaks.input = peaks.input.max(dry.abs()); }
        }
        let mut correction = [0.0; 3];
        for ((((delta, compressor), makeup), target), power) in correction.iter_mut().zip(&mut state.compressors)
            .zip(&mut state.makeup).zip(state.target_makeup).zip(power) {
            *makeup += state.smoothing * (target - *makeup);
            let gain = compressor.gain(power);
            if METER { minimum_gain = minimum_gain.min(gain); }
            *delta = gain * *makeup - 1.0;
        }
        let [low_gain, mid_gain, high_gain] = correction;
        for (&channel, [dry, low, mid, high]) in channels.iter().zip(&bands) {
            let value = ((dry + low * low_gain) + mid * mid_gain) + high * high_gain;
            *channel.add(frame) = value as f32;
            if METER { peaks.output = peaks.output.max(value.abs()); }
        }
    }
    if METER && minimum_gain < 1.0 {
        peaks.reduction_db = peaks.reduction_db.min(20.0 * unsafe { log10(minimum_gain) });
    }
}
