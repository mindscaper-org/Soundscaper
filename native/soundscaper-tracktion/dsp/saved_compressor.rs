// SPDX-License-Identifier: AGPL-3.0-only AND BSD-3-Clause
// DSP adapted from Chromium 156.0.8078.4, dynamics_compressor.cc.
// The complete upstream notice is in LICENSES/chromium-dynamics-compressor.txt.

use crate::curve::{curve, Cursor, FaderPoint};
use core::{f32::consts::FRAC_PI_2, slice};

extern "C" {
    fn asinf(value: f32) -> f32;
    fn exp(value: f64) -> f64;
    fn log10f(value: f32) -> f32;
    fn powf(base: f32, exponent: f32) -> f32;
    fn sin(value: f64) -> f64;
    fn sqrtf(value: f32) -> f32;
}

fn db(amplitude: f32) -> f32 {
    20.0 * unsafe { log10f(amplitude) }
}

fn linear(db: f32) -> f32 {
    unsafe { powf(10.0, 0.05 * db) }
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Settings {
    threshold: f32,
    knee: f32,
    ratio: f32,
    attack: f32,
    release: f32,
    makeup_gain: f32,
}

#[repr(C)]
struct Shape {
    threshold: f32,
    knee_end: f32,
    knee_end_db: f32,
    knee_output_db: f32,
    steepness: f32,
    slope: f32,
}

fn knee(input: f32, threshold: f32, steepness: f32) -> f32 {
    if input < threshold { return input; }
    let distance = -steepness * (input - threshold);
    threshold + (1.0 - unsafe { exp(f64::from(distance)) } as f32) / steepness
}

impl Shape {
    fn new(settings: Settings) -> Self {
        let threshold = linear(settings.threshold);
        let knee_end_db = settings.threshold + settings.knee;
        let knee_end = linear(knee_end_db);
        let slope = 1.0 / settings.ratio;
        let next = (f64::from(knee_end) * 1.001) as f32;
        let delta_db = db(next) - knee_end_db;
        let (mut low, mut high, mut steepness) = (0.1, 10_000.0, 5.0);
        for _ in 0..15 {
            let measured = (db(knee(next, threshold, steepness)) - db(knee(knee_end, threshold, steepness))) / delta_db;
            if measured < slope { high = steepness; } else { low = steepness; }
            steepness = unsafe { sqrtf(low * high) };
        }
        Self { threshold, knee_end, knee_end_db, slope, steepness,
            knee_output_db: db(knee(knee_end, threshold, steepness)) }
    }

    fn output(&self, input: f32) -> f32 {
        if input < self.knee_end { return knee(input, self.threshold, self.steepness); }
        linear(self.knee_output_db + self.slope * (db(input) - self.knee_end_db))
    }
}

#[repr(C)]
pub struct Compressor {
    controls: Settings,
    shape: Shape,
    post_gain: f32,
    automatic_makeup: f32,
    detector: f32,
    gain: f32,
    attack_difference: f32,
    target: f32,
    slew: f32,
    last_peak: f32,
    attenuation: f32,
    detector_release: f32,
    cursor: usize,
    primed: usize,
    quantum: usize,
}

impl Compressor {
    fn configure(&mut self, next: Settings) {
        let current = self.controls;
        let shape_changed = current.threshold != next.threshold || current.knee != next.knee || current.ratio != next.ratio;
        if shape_changed || self.automatic_makeup == 0.0 {
            self.shape = Shape::new(next);
            self.automatic_makeup = unsafe { powf(1.0 / self.shape.output(1.0), 0.6) };
            self.last_peak = -1.0;
        }
        if shape_changed || current.makeup_gain != next.makeup_gain || self.post_gain == 0.0 {
            self.post_gain = self.automatic_makeup * linear(next.makeup_gain);
        }
        self.controls = next;
    }

    fn update_envelope(&mut self, rate: f32) {
        self.target = unsafe { asinf(self.detector) } / FRAC_PI_2;
        let releasing = self.target > self.gain;
        let difference = db(self.gain / self.target);
        self.slew = if releasing {
            self.attack_difference = -1.0;
            let x = 0.25 * ((if difference.is_finite() { difference } else { -1.0 }).clamp(-12.0, 0.0) + 12.0);
            // Chromium's adaptive release interpolates four compression zones.
            let x2 = x * x;
            let base = 0.09 + 0.005_988_750_2 * x + 0.050_409_514 * x2
                + 0.012_655_417 * (x2 * x) + 0.000_946_319_4 * (x2 * x2);
            let release_frames = rate * self.controls.release.min(1.0);
            linear(5.0 / (release_frames * base))
        } else {
            self.attack_difference = self.attack_difference.max(if difference.is_finite() { difference } else { 1.0 });
            let attack_frames = rate * self.controls.attack.max(0.001);
            1.0 - unsafe { powf(0.25 / self.attack_difference.max(0.5), 1.0 / attack_frames) }
        };
    }

    fn output_gain(&mut self, peak: f32, rate: f32) -> f32 {
        if peak != self.last_peak {
            self.last_peak = peak;
            self.attenuation = if peak <= 0.0001 { 1.0 } else { self.shape.output(peak) / peak };
            let db = (-db(self.attenuation)).max(2.0);
            self.detector_release = linear(db / (0.0025 * rate)) - 1.0;
        }
        if self.attenuation > self.detector {
            self.detector = (self.detector + (self.attenuation - self.detector) * self.detector_release).min(1.0);
        } else {
            self.detector = self.attenuation;
        }
        if self.slew < 1.0 {
            self.gain += (self.target - self.gain) * self.slew;
        } else {
            self.gain = (self.gain * self.slew).min(1.0);
        }
        self.post_gain * unsafe { sin(f64::from(FRAC_PI_2 * self.gain)) } as f32
    }
}

#[repr(C)]
pub struct ControlCurve {
    points: *const FaderPoint,
    count: usize,
    preview: f32,
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_saved_compressor(state: &mut Compressor) {
    state.detector = 0.0;
    state.gain = 1.0;
    state.attack_difference = -1.0;
    state.cursor = 0;
    state.primed = 0;
    state.quantum = 0;
}

/// Tracktion supplies disjoint programme planes and `width * delay` history
/// samples. The optional curve array follows the order of the five k-rate
/// controls. Persist both 128-frame control and 32-frame envelope clocks
/// across native device and WASM block boundaries.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_saved_compressor(
    state: &mut Compressor, settings: &Settings, history: *mut f32, delay: usize,
    programme: *const *mut f32, width: usize, start: usize, frames: usize,
    time: f64, sample_rate: f64, curves: *const [ControlCurve; 5],
) {
    let planes = slice::from_raw_parts(programme, width);
    let rate = sample_rate as f32;
    let mut automation = curves.as_ref().map(|curves| {
        let [threshold, knee, ratio, attack, release] = curves.each_ref();
        [control(threshold, time, settings.threshold), control(knee, time, settings.knee),
            control(ratio, time, settings.ratio), control(attack, time, settings.attack),
            control(release, time, settings.release)]
    });
    for offset in 0..frames {
        if state.quantum == 0 {
            let mut next = *settings;
            if let Some(cursors) = &mut automation {
                let clock = time + offset as f64 / sample_rate;
                let [threshold, knee, ratio, attack, release] = cursors.each_mut().map(|cursor| cursor.at(clock));
                next = Settings { threshold, knee, ratio, attack, release, ..next };
            }
            state.configure(next);
        }
        if state.quantum % 32 == 0 { state.update_envelope(rate); }
        let frame = start + offset;
        let peak = planes.iter().fold(0.0_f32, |peak, plane| peak.max(sample(*plane.add(frame)).abs()));
        let gain = state.output_gain(peak, rate);
        for (index, plane) in planes.iter().enumerate() {
            let output = plane.add(frame);
            let slot = history.add(index * delay + state.cursor);
            let delayed = if state.primed == delay { *slot } else { 0.0 };
            *slot = sample(*output);
            *output = delayed * gain;
        }
        state.cursor += 1;
        if state.cursor == delay { state.cursor = 0; }
        state.primed = (state.primed + 1).min(delay);
        state.quantum = (state.quantum + 1) % 128;
    }
}

unsafe fn control(values: &ControlCurve, time: f64, fallback: f32) -> Cursor<'_> {
    if values.preview.is_finite() { Cursor::new(&[], time, values.preview) }
    else { Cursor::new(curve(values.points, values.count), time, fallback) }
}

fn sample(value: f32) -> f32 {
    if value.is_finite() { value } else { 0.0 }
}
