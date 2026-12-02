// SPDX-License-Identifier: AGPL-3.0-only

//! Real TCX spectrum packing and transforms from 3GPP TS 26.290 §5.3.5.
//! TCX uses transform lengths of 288, 576 and 1152, including look-ahead.

use std::{error::Error, f64::consts::TAU, fmt, ops, sync::OnceLock};

const MAX_TRANSFORM_SAMPLES: usize = FrameLength::Tcx1024.transform_samples();
static ROOTS: OnceLock<[Complex; MAX_TRANSFORM_SAMPLES]> = OnceLock::new();

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FrameLength {
    Tcx256,
    Tcx512,
    Tcx1024,
}

impl FrameLength {
    pub const fn core_samples(self) -> usize {
        match self {
            Self::Tcx256 => 256,
            Self::Tcx512 => 512,
            Self::Tcx1024 => 1024,
        }
    }

    pub const fn transform_samples(self) -> usize {
        self.core_samples() + self.core_samples() / 8
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SpectrumError {
    Length,
    NonFinite,
}

impl fmt::Display for SpectrumError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Length => out.write_str("incorrect TCX transform length"),
            Self::NonFinite => out.write_str("nonfinite TCX sample or coefficient"),
        }
    }
}

impl Error for SpectrumError {}

#[derive(Debug)]
pub struct PackedSpectrum {
    // DC is real. Slot 1 carries the zeroed Nyquist coefficient. Each remaining bin uses Re, Im.
    coefficients: Box<[f32]>,
}

impl PackedSpectrum {
    pub fn forward(frame: FrameLength, samples: &[f32]) -> Result<Self, SpectrumError> {
        validate(frame, samples)?;
        let input: Vec<_> = samples
            .iter()
            .map(|&x| Complex::real(f64::from(x)))
            .collect();
        let transformed = transform(&input);
        let scale = 1.0 / samples.len() as f64;
        let mut packed = Vec::with_capacity(samples.len());
        packed.extend([(transformed[0].re * scale) as f32, 0.0]);
        for bin in &transformed[1..samples.len() / 2] {
            packed.extend([(bin.re * scale) as f32, (bin.im * scale) as f32]);
        }
        Self::from_coefficients(frame, packed)
    }

    pub fn from_coefficients(
        frame: FrameLength,
        mut values: Vec<f32>,
    ) -> Result<Self, SpectrumError> {
        validate(frame, &values)?;
        values[1] = 0.0;
        Ok(Self {
            coefficients: values.into_boxed_slice(),
        })
    }

    pub fn coefficients(&self) -> &[f32] {
        &self.coefficients
    }

    pub fn inverse(&self) -> Vec<f32> {
        self.inverse_real()
            .into_iter()
            .map(|sample| sample as f32)
            .collect()
    }

    pub(crate) fn inverse_real(&self) -> Vec<f64> {
        let size = self.coefficients.len();
        let mut input = vec![Complex::default(); size];
        input[0] = Complex::real(f64::from(self.coefficients[0]));
        for (index, pair) in self.coefficients.chunks_exact(2).enumerate().skip(1) {
            // Conjugate the input to use the same roots for the inverse. The
            // final conjugation has no effect on the real samples we return.
            input[index] = Complex {
                re: f64::from(pair[0]),
                im: -f64::from(pair[1]),
            };
            input[size - index] = Complex {
                im: -input[index].im,
                ..input[index]
            };
        }
        transform(&input).into_iter().map(|bin| bin.re).collect()
    }
}

fn validate(frame: FrameLength, values: &[f32]) -> Result<(), SpectrumError> {
    if values.len() != frame.transform_samples() {
        return Err(SpectrumError::Length);
    }
    if values.iter().any(|value| !value.is_finite()) {
        return Err(SpectrumError::NonFinite);
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Default)]
struct Complex {
    re: f64,
    im: f64,
}

impl Complex {
    const fn real(re: f64) -> Self {
        Self { re, im: 0.0 }
    }
}

impl ops::AddAssign for Complex {
    fn add_assign(&mut self, rhs: Self) {
        self.re += rhs.re;
        self.im += rhs.im;
    }
}

impl ops::Mul for Complex {
    type Output = Self;

    fn mul(self, rhs: Self) -> Self {
        Self {
            re: self.re * rhs.re - self.im * rhs.im,
            im: self.im * rhs.re + self.re * rhs.im,
        }
    }
}

fn transform(input: &[Complex]) -> Vec<Complex> {
    let roots = ROOTS.get_or_init(|| {
        std::array::from_fn(|index| {
            let angle = -TAU * index as f64 / MAX_TRANSFORM_SAMPLES as f64;
            let (im, re) = angle.sin_cos();
            Complex { re, im }
        })
    });
    let mut output = vec![Complex::default(); input.len()];
    transform_strided(input, 1, roots, &mut output);
    output
}

fn transform_strided(input: &[Complex], stride: usize, roots: &[Complex], output: &mut [Complex]) {
    let size = output.len();
    if size == 1 {
        output[0] = input[0];
        return;
    }
    // All supported sizes factor into 2s and 3s. Recursion uses disjoint output
    // ranges for the smaller transforms, then combines one bin at a time.
    let radix = if size % 2 == 0 { 2 } else { 3 };
    let part_size = size / radix;
    for (branch, part) in output.chunks_exact_mut(part_size).enumerate() {
        transform_strided(&input[branch * stride..], stride * radix, roots, part);
    }
    for bin in 0..part_size {
        let mut branches = [Complex::default(); 3];
        for (branch, value) in branches[..radix].iter_mut().enumerate() {
            *value = output[bin + branch * part_size];
        }
        for band in 0..radix {
            let coefficient = bin + band * part_size;
            let mut value = Complex::default();
            for (branch, component) in branches[..radix].iter().enumerate() {
                let root = (branch * coefficient * (roots.len() / size)) % roots.len();
                value += *component * roots[root];
            }
            output[coefficient] = value;
        }
    }
}
