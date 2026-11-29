// SPDX-License-Identifier: AGPL-3.0-only

use core::slice;

#[repr(C)]
pub struct FaderPoint {
    pub time: f64,
    pub value: f32,
    pub linear: u32,
}

pub struct Cursor<'a> {
    remaining: &'a [FaderPoint],
    previous: Option<&'a FaderPoint>,
    fallback: f32,
}

// Graph timestamps arrive as seconds. Tolerate their rounding at an exact
// knot without moving a discontinuity by a sample on a supported clock.
const TIME_EPSILON: f64 = 1e-10;

pub unsafe fn curve<'a>(points: *const FaderPoint, count: usize) -> &'a [FaderPoint] {
    if count == 0 { &[] } else { slice::from_raw_parts(points, count) }
}

impl<'a> Cursor<'a> {
    pub fn new(points: &'a [FaderPoint], time: f64, fallback: f32) -> Self {
        let next = points.partition_point(|point| point.time <= time + TIME_EPSILON);
        Self {
            remaining: points.get(next..).unwrap_or_default(),
            previous: points.get(..next).and_then(|earlier| earlier.last()),
            fallback,
        }
    }

    pub fn at(&mut self, time: f64) -> f32 {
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

/// Returns how long Tracktion can render with the current held pitch value.
/// The immutable point array has a value at time zero and increasing times.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_pitch_span(
    points: *const FaderPoint,
    count: usize,
    time: f64,
    sample_period: f64,
    maximum_frames: usize,
    semitones: &mut f32,
) -> usize {
    let cursor = Cursor::new(curve(points, count), time, 0.0);
    *semitones = cursor.previous.or_else(|| cursor.remaining.first()).map_or(0.0, |point| point.value);
    let Some(next) = cursor.remaining.first() else { return maximum_frames; };
    // Use the first output sample at or after the knot. The epsilon is the
    // same one used to recover the held value when a seek lands on that knot.
    let distance = (next.time - time - TIME_EPSILON) / sample_period;
    let whole = distance as usize;
    let frames = whole.saturating_add(usize::from((whole as f64) < distance));
    frames.max(1).min(maximum_frames)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pitch_span_cuts_at_knots_under_rounding_and_chases_after_rewind() {
        let period = 1.0 / 48_000.0;
        let points = [
            FaderPoint { time: 0.0, value: 0.0, linear: 0 },
            FaderPoint { time: 11.0 * period, value: 11.99, linear: 0 },
            FaderPoint { time: 20.5 * period, value: -7.5, linear: 0 },
        ];
        let span = |frame: f64, maximum_frames| {
            let mut value = 0.0;
            let length = unsafe { soundscaper_tracktion_pitch_span(points.as_ptr(), points.len(),
                frame * period, period, maximum_frames, &mut value) };
            (length, value)
        };
        assert_eq!(span(5.0, 32), (6, 0.0));
        assert_eq!(span(10.9999999999, 32), (10, 11.99));
        assert_eq!(span(15.0, 2), (2, 11.99));
        assert_eq!(span(20.0, 32), (1, 11.99));
        assert_eq!(span(21.0, 32), (32, -7.5));
        assert_eq!(span(0.0, 32), (11, 0.0));
    }
}
