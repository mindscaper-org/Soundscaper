// SPDX-License-Identifier: AGPL-3.0-only

use core::f64::consts::{PI, SQRT_2, TAU};
use core::slice;

use super::filter::{filter_cascade, Coefficients, Delay};

const MAX_BANDS: usize = 240;
const PEAK_FLOOR: f64 = 0.0001;

extern "C" {
    fn sin(value: f64) -> f64;
    fn cos(value: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
    fn sqrt(value: f64) -> f64;
    fn log2(value: f64) -> f64;
}

#[repr(C)]
pub struct VocoderSettings {
    bands: usize,
    distance: f64,
    carrier: f64,
    noise: f64,
    radar: f64,
    radar_frequency: f64,
    output_gain: f64,
    keep_voice: bool,
}

#[repr(C)]
struct Band {
    filter: Coefficients,
    envelope: [Coefficients; 4],
    rotation_real: f64,
    rotation_imaginary: f64,
}

#[repr(C)]
pub struct VocoderBank {
    coefficients: [Band; MAX_BANDS],
    band_count: usize,
    carrier_gain: f64,
    noise_gain: f64,
    pulse_gain: f64,
    output_gain: f64,
    pulse_increment: f64,
    keep_voice: bool,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct BandHistory {
    analysis: Delay,
    carrier: Delay,
    synthesis: Delay,
    envelope: [Delay; 4],
    real: f64,
    imaginary: f64,
}

#[repr(C)]
pub struct VocoderStream {
    history: [BandHistory; MAX_BANDS],
    peak: f64,
    pulse_phase: f64,
    noise: u32,
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_vocoder(bank: &mut VocoderBank, rate: f64, settings: &VocoderSettings) {
    let count = settings.bands.clamp(1, MAX_BANDS);
    let octaves = unsafe { log2(rate / 2.205 / 20.0) };
    let ratio = unsafe { pow(2.0, octaves / count as f64) };
    let first_frequency = 20.0 * unsafe { sqrt(ratio) };
    let quality = SQRT_2 * count as f64 / octaves;
    let envelope_quality: [f64; 4] = core::array::from_fn(|index| {
        1.0 / (2.0 * unsafe { cos((2 * index + 1) as f64 * PI / 16.0) })
    });
    for (index, band) in bank.coefficients.iter_mut().take(count).enumerate() {
        let frequency = first_frequency * unsafe { pow(ratio, index as f64) };
        let angle = TAU * frequency / rate;
        let (sine, cosine) = unsafe { (sin(angle), cos(angle)) };
        let alpha = sine / (2.0 * quality);
        band.filter = Coefficients::normalized(alpha, 0.0, -alpha, 1.0 + alpha, -2.0 * cosine, 1.0 - alpha);
        band.rotation_real = cosine;
        band.rotation_imaginary = sine;
        let envelope_angle = TAU * (frequency / settings.distance) / rate;
        let (sine, cosine) = unsafe { (sin(envelope_angle), cos(envelope_angle)) };
        for (section, quality) in band.envelope.iter_mut().zip(envelope_quality) {
            let alpha = sine / (2.0 * quality);
            let lowpass = (1.0 - cosine) * 0.5;
            *section = Coefficients::normalized(lowpass, 2.0 * lowpass, lowpass, 1.0 + alpha, -2.0 * cosine, 1.0 - alpha);
        }
    }
    bank.band_count = count;
    bank.carrier_gain = unsafe { sqrt(settings.carrier / 100.0) };
    bank.noise_gain = (settings.noise / 100.0) * (settings.noise / 100.0);
    bank.pulse_gain = unsafe { sqrt(settings.radar / 100.0) };
    bank.output_gain = unsafe { pow(10.0, settings.output_gain / 20.0) };
    bank.pulse_increment = settings.radar_frequency / rate;
    bank.keep_voice = settings.keep_voice;
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_vocoder(stream: &mut VocoderStream) {
    stream.history.fill(BandHistory { real: 1.0, ..BandHistory::default() });
    stream.peak = PEAK_FLOOR;
    stream.pulse_phase = 1.0;
    stream.noise = 0x6d2b79f5;
}

fn sample(value: f32) -> f64 { if value.is_finite() { f64::from(value) } else { 0.0 } }

fn tick(value: f64, filter: &Coefficients, delay: &mut Delay) -> f64 {
    filter_cascade(value, slice::from_ref(filter), slice::from_mut(delay), 1)
}

impl VocoderStream {
    fn carrier(&mut self, bank: &VocoderBank, right: f64, mono: bool) -> f64 {
        self.noise ^= self.noise << 13;
        self.noise ^= self.noise >> 17;
        self.noise ^= self.noise << 5;
        let noise = f64::from(self.noise) / 2147483648.0 - 1.0;
        let pulse = if self.pulse_phase >= 1.0 { 1.0 } else { 0.0 };
        self.pulse_phase -= pulse;
        self.pulse_phase += bank.pulse_increment;
        let mut carrier = right * bank.carrier_gain + (noise * bank.noise_gain + pulse * bank.pulse_gain);
        if mono {
            for (history, band) in self.history.iter_mut().zip(&bank.coefficients).take(bank.band_count) {
                let real = history.real;
                let imaginary = history.imaginary;
                history.real = real * band.rotation_real - imaginary * band.rotation_imaginary;
                history.imaginary = imaginary * band.rotation_real + real * band.rotation_imaginary;
                carrier += imaginary * 0.5 * bank.carrier_gain / bank.band_count as f64;
            }
        }
        carrier
    }

    fn modulate(&mut self, bank: &VocoderBank, voice: f64, carrier: f64) -> f32 {
        let mut sum = 0.0;
        for (history, band) in self.history.iter_mut().zip(&bank.coefficients).take(bank.band_count) {
            let analysis = tick(voice, &band.filter, &mut history.analysis).abs();
            let level = filter_cascade(analysis, &band.envelope, &mut history.envelope, 4);
            let pitched = tick(carrier, &band.filter, &mut history.carrier);
            sum += tick(pitched * level, &band.filter, &mut history.synthesis);
        }
        self.peak = self.peak.max(sum.abs());
        (sum / self.peak * bank.output_gain) as f32
    }
}

/// Tracktion supplies the programme planes in place, including the stereo carrier when present.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_vocoder(stream: &mut VocoderStream, bank: &VocoderBank,
    planes: *const *mut f32, width: usize, start: usize, frames: usize) {
    let planes = unsafe { slice::from_raw_parts(planes, width) };
    let Some((&left, other)) = planes.split_first() else { return; };
    let right = other.first().copied();
    for frame in start..start + frames {
        let voice = sample(unsafe { *left.add(frame) });
        let external = right.map_or(0.0, |plane| sample(unsafe { *plane.add(frame) }));
        let carrier = stream.carrier(bank, external, right.is_none());
        let result = stream.modulate(bank, voice, carrier);
        unsafe { *left.add(frame) = if right.is_some() && bank.keep_voice { voice as f32 } else { result }; }
        if let Some(plane) = right { unsafe { *plane.add(frame) = result; } }
    }
    for &plane in other.iter().skip(1) {
        for frame in start..start + frames {
            let value = unsafe { &mut *plane.add(frame) };
            if !value.is_finite() { *value = 0.0; }
        }
    }
}
