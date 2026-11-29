/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Adapted from the Audacity contributors' ScienFilterBase.cpp in Audacity
 * 3.7.7, commit 5ef610ed23260d6d648175735bb16b32536eb30b, and its Soundscaper
 * port in classic-filter-coefficients.js. See THIRD_PARTY_LICENSES.md.
 */

use core::f64::consts::{LN_10, PI};

extern "C" {
    fn cos(angle: f64) -> f64;
    fn sin(angle: f64) -> f64;
    fn tan(angle: f64) -> f64;
    fn sinh(value: f64) -> f64;
    fn cosh(value: f64) -> f64;
    fn exp(value: f64) -> f64;
    fn log(value: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
    fn sqrt(value: f64) -> f64;
}

const SECTIONS: usize = 5;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(super) struct Biquad {
    pub b0: f64, pub b1: f64, pub b2: f64, pub a1: f64, pub a2: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(super) struct History {
    x1: f64, x2: f64, y1: f64, y2: f64,
}

impl History {
    pub(super) fn process(&mut self, sample: f64, section: Biquad, a0: f64) -> f64 {
        let result = (sample * section.b0 + self.x1 * section.b1 + self.x2 * section.b2
            - self.y1 * section.a1 - self.y2 * section.a2) / a0;
        *self = Self { x1: sample, x2: self.x1, y1: result, y2: self.y1 };
        result
    }
}

#[derive(Clone, Copy)]
struct Complex { real: f64, imaginary: f64 }

impl Complex {
    fn norm(self) -> f64 { self.real * self.real + self.imaginary * self.imaginary }

    fn divide(self, denominator: Self) -> Self {
        let magnitude = denominator.norm();
        Self {
            real: (self.real * denominator.real + self.imaginary * denominator.imaginary) / magnitude,
            imaginary: (self.imaginary * denominator.real - self.real * denominator.imaginary) / magnitude,
        }
    }

    fn bilinear(self) -> Self {
        let distance = 1.0 - self.real;
        let denominator = distance * distance + self.imaginary * self.imaginary;
        Self {
            real: (1.0 - self.real * self.real - self.imaginary * self.imaginary) / denominator,
            imaginary: 2.0 * self.imaginary / denominator,
        }
    }

    fn highpass(self, beta: f64) -> Self {
        Self { real: beta - self.real, imaginary: -self.imaginary }
            .divide(Self { real: 1.0 - beta * self.real, imaginary: -beta * self.imaginary })
    }

    fn distance_to_real(self, reference: f64) -> f64 {
        let difference = reference - self.real;
        f64::from((difference * difference + self.imaginary * self.imaginary) as f32)
    }
}

fn pair(pole: Complex, zero: Complex, gain: f64) -> Biquad {
    Biquad { b0: gain, b1: -2.0 * zero.real * gain, b2: zero.norm() * gain,
        a1: -2.0 * pole.real, a2: pole.norm() }
}

fn single(pole: Complex, zero: f64, gain: f64) -> Biquad {
    Biquad { b0: gain, b1: -zero * gain, b2: 0.0, a1: -pole.real, a2: 0.0 }
}

fn scale_numerator(section: &mut Biquad, gain: f64) {
    section.b0 *= gain;
    section.b1 *= gain;
    section.b2 *= gain;
}

fn butterworth(sections: &mut [Biquad; SECTIONS], order: usize, warped: f64, reference: f64) {
    let zero = Complex { real: -reference, imaginary: 0.0 };
    let odd = order % 2;
    let mut distance = 1.0;
    if odd != 0 {
        let pole = Complex { real: -warped, imaginary: 0.0 }.bilinear();
        sections[0] = single(pole, zero.real, 1.0);
        distance = 1.0 - reference * pole.real;
    }
    for (index, section) in sections.iter_mut().skip(odd).take(order / 2).enumerate() {
        let position = index as f64 + if odd != 0 { 1.0 } else { 0.5 };
        let angle = PI - position * PI / order as f64;
        let pole = unsafe { Complex { real: warped * cos(angle), imaginary: warped * sin(angle) } }.bilinear();
        *section = pair(pole, zero, 1.0);
        distance *= pole.distance_to_real(reference);
    }
    scale_numerator(&mut sections[0], distance / unsafe { pow(2.0, order as f64) });
}

fn chebyshev(sections: &mut [Biquad; SECTIONS], order: usize, warped: f64, normalized: f64,
    reference: f64, db: f64, inverse: bool) {
    let ripple = db.max(0.001);
    let epsilon = unsafe { if inverse { exp(-LN_10 * ripple / 20.0) } else {
        sqrt(pow(10.0, ripple / 10.0) - 1.0)
    }};
    let scale = unsafe { log(1.0 / epsilon + sqrt(1.0 / (epsilon * epsilon) + 1.0)) } / order as f64;
    let (beta, hyperbolic_sine, hyperbolic_cosine) = unsafe { (cos(normalized * PI), sinh(scale), cosh(scale)) };
    let high = reference < 0.0;
    let real_zero = -reference;
    let pairs = order / 2;
    for (index, section) in sections.iter_mut().take(pairs + order % 2).enumerate() {
        let angle = (2 * index + 1) as f64 * PI / (2 * order) as f64;
        let (sine, cosine) = unsafe { (sin(angle), cos(angle)) };
        let real_only = index == pairs;
        if real_only && !inverse {
            let mut pole = Complex { real: -warped * hyperbolic_sine, imaginary: 0.0 }.bilinear();
            if high { pole = pole.highpass(beta); }
            *section = single(pole, real_zero, unsafe { sqrt(pole.distance_to_real(reference)) } / 2.0);
            continue;
        }
        let prototype = Complex { real: -hyperbolic_sine * sine, imaginary: hyperbolic_cosine * cosine };
        let mut pole = if inverse {
            Complex { real: warped, imaginary: 0.0 }.divide(prototype)
        } else {
            Complex { real: -warped * hyperbolic_sine * sine, imaginary: warped * hyperbolic_cosine * cosine }
        }.bilinear();
        if real_only {
            // Audacity's odd-order inverse high-pass uses this denominator
            // for the real-only section.
            if high {
                pole = Complex { real: beta - pole.real, imaginary: -pole.imaginary }
                    .divide(Complex { real: 1.0 - beta * pole.real, imaginary: -pole.imaginary });
            }
            *section = single(pole, real_zero, unsafe { sqrt(pole.distance_to_real(reference)) } / 2.0);
            continue;
        }
        let mut zero = if inverse { Complex { real: 0.0, imaginary: warped / cosine }.bilinear() }
            else { Complex { real: real_zero, imaginary: 0.0 } };
        if high {
            pole = pole.highpass(beta);
            if inverse { zero = zero.highpass(beta); }
        }
        let distance = if inverse { zero.distance_to_real(reference) } else { 4.0 };
        *section = pair(pole, zero, pole.distance_to_real(reference) / distance);
    }
    if !inverse && order % 2 == 0 {
        scale_numerator(&mut sections[0], unsafe { exp(-LN_10 * ripple / 20.0) });
    }
}

#[repr(C)]
pub struct ClassicFilterSettings {
    cutoff: f64, ripple: f64, attenuation: f64,
    family: u32, highpass: u32, order: u32,
}

#[repr(C)]
pub struct ClassicFilterState {
    coefficients: [Biquad; SECTIONS],
    history: [[History; SECTIONS]; 32],
    sections: u32,
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_classic_filter(state: &mut ClassicFilterState, rate: f64,
    settings: &ClassicFilterSettings) {
    let order = settings.order as usize;
    // Match the old live filter if a lower device clock crosses Nyquist.
    let ratio = settings.cutoff / (rate / 2.0);
    let normalized = if ratio >= 1.0 { 0.9999 } else { ratio };
    let warped = unsafe { tan(PI * normalized / 2.0) };
    let reference = if settings.highpass == 0 { 1.0 } else { -1.0 };
    state.sections = ((order + 1) / 2) as u32;
    match settings.family {
        0 => butterworth(&mut state.coefficients, order, warped, reference),
        1 => chebyshev(&mut state.coefficients, order, warped, normalized, reference, settings.ripple, false),
        _ => chebyshev(&mut state.coefficients, order, warped, normalized, reference, settings.attenuation, true),
    }
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_classic_filter(state: &mut ClassicFilterState) {
    state.history.fill([History::default(); SECTIONS]);
}

/// The caller provides disjoint channel buffers covering start + frames samples.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_classic_filter(state: &mut ClassicFilterState, channels: *const *mut f32,
    width: usize, start: usize, frames: usize) {
    for (&channel, history) in core::slice::from_raw_parts(channels, width).iter().zip(&mut state.history) {
        let samples = core::slice::from_raw_parts_mut(channel.add(start), frames);
        for sample in samples {
            let mut value = if sample.is_finite() { *sample } else { 0.0 };
            for (section, delay) in state.coefficients.iter().take(state.sections as usize).zip(history.iter_mut()) {
                value = delay.process(f64::from(value), *section, 1.0) as f32;
            }
            *sample = value;
        }
    }
}
