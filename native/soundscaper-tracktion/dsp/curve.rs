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
