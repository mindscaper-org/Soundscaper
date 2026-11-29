// SPDX-License-Identifier: AGPL-3.0-only

use core::{f64::consts::FRAC_PI_2, slice};

extern "C" {
    fn sin(angle: f64) -> f64;
    fn cos(angle: f64) -> f64;
}

#[repr(C)]
pub struct FaderPoint {
    time: f64,
    value: f32,
    linear: u32,
}

struct Cursor<'a> {
    remaining: &'a [FaderPoint],
    previous: Option<&'a FaderPoint>,
    fallback: f32,
}

// Graph timestamps arrive as seconds. Tolerate their rounding at an exact
// knot without moving a discontinuity by a sample on a supported clock.
const TIME_EPSILON: f64 = 1e-10;

unsafe fn curve<'a>(points: *const FaderPoint, count: usize) -> &'a [FaderPoint] {
    if count == 0 { &[] } else { slice::from_raw_parts(points, count) }
}

impl<'a> Cursor<'a> {
    fn new(points: &'a [FaderPoint], time: f64, fallback: f32) -> Self {
        let next = points.partition_point(|point| point.time <= time + TIME_EPSILON);
        Self {
            remaining: points.get(next..).unwrap_or_default(),
            previous: points.get(..next).and_then(|earlier| earlier.last()),
            fallback,
        }
    }

    fn at(&mut self, time: f64) -> f32 {
        while let Some((next, remaining)) = self.remaining.split_first() {
            if next.time > time + TIME_EPSILON {
                break;
            }
            self.previous = Some(next);
            self.remaining = remaining;
        }
        let next = self.remaining.first();
        let Some(previous) = self.previous else {
            return next.map_or(self.fallback, |first| first.value);
        };
        if let Some(next) = next.filter(|_| previous.linear != 0) {
            let fraction = ((time - previous.time) / (next.time - previous.time)).clamp(0.0, 1.0);
            (f64::from(previous.value) + f64::from(next.value - previous.value) * fraction) as f32
        } else {
            previous.value
        }
    }
}

#[derive(Default)]
#[repr(C)]
pub struct PreviewRamp {
    value: f32,
    target: f32,
    weight: f32,
    frames_left: u32,
}

impl PreviewRamp {
    fn sample(&mut self, authored: f32, target: Option<f32>, ramp_frames: u32) -> f32 {
        let delta = 1.0 / ramp_frames.max(1) as f32;
        if let Some(target) = target {
            if self.weight == 0.0 {
                self.value = target;
                self.target = target;
                self.frames_left = 0;
            } else if self.target != target {
                self.target = target;
                self.frames_left = ramp_frames;
            }
            if self.frames_left > 0 {
                self.value += (self.target - self.value) / self.frames_left as f32;
                self.frames_left -= 1;
            }
            self.weight = (self.weight + delta).min(1.0);
        } else if self.weight > 0.0 {
            self.weight = (self.weight - delta).max(0.0);
        } else {
            return authored;
        }
        authored + (self.value - authored) * self.weight
    }
}

#[repr(C)]
pub struct FaderBlock {
    time: f64,
    sample_period: f64,
    gain: f32,
    pan: f32,
    gain_preview: f32,
    pan_preview: f32,
    polarity: f32,
    ramp_frames: u32,
    mono: u32,
}

fn pan_coefficients(position: f32, mono: bool) -> (f32, f32) {
    let angle = if mono { (1.0 + f64::from(position)) * 0.5 } else { f64::from(position.abs()) } * FRAC_PI_2;
    // SAFETY: C's libm functions accept every finite angle.
    unsafe { (cos(angle) as f32, sin(angle) as f32) }
}

/// Tracktion supplies disjoint writable audio buffers and immutable, validated
/// point arrays. Empty point arrays may use null pointers. The two preview states
/// belong to one fader and are accessed only by its audio processor.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_automate_fader(
    left: *mut f32,
    right: *mut f32,
    frames: usize,
    gain: *const FaderPoint,
    gain_count: usize,
    pan: *const FaderPoint,
    pan_count: usize,
    mute: *const FaderPoint,
    mute_count: usize,
    gain_ramp: &mut PreviewRamp,
    pan_ramp: &mut PreviewRamp,
    settings: &FaderBlock,
) {
    let mut gain = Cursor::new(curve(gain, gain_count), settings.time, settings.gain);
    let mut pan = Cursor::new(curve(pan, pan_count), settings.time, settings.pan);
    let mut mute = Cursor::new(curve(mute, mute_count), settings.time, 0.0);
    let gain_override = (settings.gain_preview >= 0.0).then_some(settings.gain_preview);
    let pan_override = (settings.pan_preview <= 1.0).then_some(settings.pan_preview);
    let mono = settings.mono != 0;
    let mut cached_pan = f32::NAN;
    let (mut retained, mut crossed) = (0.0, 0.0);
    for frame in 0..frames {
        let time = settings.time + frame as f64 * settings.sample_period;
        let level = gain_ramp.sample(gain.at(time), gain_override, settings.ramp_frames)
            * settings.polarity * (1.0 - mute.at(time));
        let position = pan_ramp.sample(pan.at(time), pan_override, settings.ramp_frames);
        if cached_pan != position {
            (retained, crossed) = pan_coefficients(position, mono);
            cached_pan = position;
        }
        let l = *left.add(frame);
        let r = *right.add(frame);
        let (a, b) = if mono {
            (l * retained, l * crossed)
        } else if position < 0.0 {
            (l + r * crossed, r * retained)
        } else if position > 0.0 {
            (l * retained, r + l * crossed)
        } else {
            (l, r)
        };
        *left.add(frame) = a * level;
        *right.add(frame) = b * level;
    }
}

/// Applies a validated gain envelope in place to one planar Tracktion channel.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_apply_gain_curve(
    samples: *mut f32,
    frames: usize,
    points: *const FaderPoint,
    count: usize,
    time: f64,
    sample_period: f64,
    multiplier: f32,
    preview: f32,
    preview_frames: u32,
    ramp: *mut PreviewRamp,
) {
    let mut gain = Cursor::new(curve(points, count), time, 1.0);
    let preview = (preview >= 0.0).then_some(preview);
    let mut ramp = ramp.as_mut();
    for frame in 0..frames {
        let authored = gain.at(time + frame as f64 * sample_period);
        let value = match ramp.as_deref_mut() {
            Some(ramp) => ramp.sample(authored, preview, preview_frames),
            None => authored,
        };
        *samples.add(frame) *= value * multiplier;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(time: f64, value: f32, linear: bool) -> FaderPoint {
        FaderPoint { time, value, linear: u32::from(linear) }
    }

    #[test]
    fn fader_interpolates_linear_gain_and_retains_the_exact_step_across_blocks() {
        let gain = [point(0.0, 1.0, true), point(0.5, 3.0, false), point(0.5, 0.5, false)];
        let mut settings = FaderBlock {
            time: 0.0, sample_period: 0.125, gain: 1.0, pan: 0.0,
            gain_preview: -1.0, pan_preview: 2.0, polarity: 1.0, ramp_frames: 4, mono: 0,
        };
        let mut left = [1.0; 6];
        let mut right = [-1.0; 6];
        let (mut gain_ramp, mut pan_ramp) = (PreviewRamp::default(), PreviewRamp::default());
        for offset in [0, 3] {
            settings.time = offset as f64 * settings.sample_period;
            unsafe {
                soundscaper_tracktion_automate_fader(left.as_mut_ptr().add(offset), right.as_mut_ptr().add(offset),
                    3, gain.as_ptr(), gain.len(), core::ptr::null(), 0, core::ptr::null(), 0,
                    &mut gain_ramp, &mut pan_ramp, &settings);
            }
        }
        assert_eq!(left, [1.0, 1.5, 2.0, 2.5, 0.5, 0.5]);
        assert_eq!(right, left.map(|value| -value));
    }

    #[test]
    fn releasing_the_preview_returns_to_moving_authored_values() {
        let mut preview = PreviewRamp::default();
        assert_eq!(preview.sample(0.0, Some(1.0), 4), 0.25);
        for _ in 0..3 { preview.sample(0.0, Some(1.0), 4); }
        assert_eq!(preview.sample(0.0, Some(0.5), 4), 0.875);
        assert_eq!(preview.sample(0.375, None, 4), 0.75);
        for authored in [0.25, 0.5, 0.75] { preview.sample(authored, None, 4); }
        assert_eq!(preview.sample(0.625, None, 4), 0.625);
    }
}
