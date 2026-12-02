// SPDX-License-Identifier: AGPL-3.0-only

//! Nearest-point search in the RE8 lattice used by AMR-WB+ TCX.
//! See 3GPP TS 26.290 §5.3.5.7, step 3.

pub const DIMENSIONS: usize = 8;
pub type Point = [i32; DIMENSIONS];

pub fn contains(point: &Point) -> bool {
    let parity = point[0] & 1;
    point.iter().all(|coordinate| coordinate & 1 == parity)
        && point.iter().map(|&x| i64::from(x)).sum::<i64>() % 4 == 0
}

pub fn nearest(input: [f32; DIMENSIONS]) -> Option<Point> {
    let input = input.map(f64::from);
    let limit = f64::from(i32::MAX - 4);
    if input
        .iter()
        .any(|&value| !value.is_finite() || value.abs() > limit)
    {
        return None;
    }

    let even = nearest_coset(input, 0);
    let odd = nearest_coset(input, 1);
    let distance = |point: Point| {
        input
            .iter()
            .zip(point)
            .map(|(&x, y)| (x - f64::from(y)).powi(2))
            .sum::<f64>()
    };
    Some(if distance(even) <= distance(odd) {
        even
    } else {
        odd
    })
}

fn nearest_coset(input: [f64; DIMENSIONS], offset: i32) -> Point {
    let mut point = input.map(|x| 2 * ((x - f64::from(offset)) / 2.0).round() as i32 + offset);
    if !contains(&point) {
        let residual = |index: usize| input[index] - f64::from(point[index]);
        let mut farthest = 0;
        for index in 1..DIMENSIONS {
            if residual(index).abs() > residual(farthest).abs() {
                farthest = index;
            }
        }
        point[farthest] += if residual(farthest) < 0.0 { -2 } else { 2 };
    }
    point
}
