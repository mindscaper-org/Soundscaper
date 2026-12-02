// SPDX-License-Identifier: AGPL-3.0-only

//! Low-band linear prediction, from TS 26.290 §5.3.2 and TS 26.190 §5.2.4.

use std::fmt;

const ORDER: usize = 16;
pub const SUBFRAME_SAMPLES: usize = 64;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    InvalidIsp,
    NonFiniteSample,
}

impl fmt::Display for Error {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidIsp => out.write_str("invalid AMR-WB+ immittance spectral pairs"),
            Self::NonFiniteSample => out.write_str("nonfinite AMR-WB+ synthesis sample"),
        }
    }
}

impl std::error::Error for Error {}

#[derive(Clone, Copy, Debug)]
pub struct Predictor([f64; ORDER]);

impl Predictor {
    pub fn from_isp(isp: [f64; ORDER]) -> Result<Self, Error> {
        validate_isp(&isp)?;
        Ok(Self::from_valid_isp(isp))
    }

    pub fn coefficients(&self) -> &[f64; ORDER] {
        &self.0
    }

    fn from_valid_isp(isp: [f64; ORDER]) -> Self {
        let reflection = isp[ORDER - 1];
        let roots = &isp[..ORDER - 1];
        let even = polynomial(roots.iter().step_by(2).copied());
        let odd = polynomial(roots.iter().skip(1).step_by(2).copied());
        let coefficients = std::array::from_fn(|index| {
            let lag = index + 1;
            let shifted = if lag >= 2 { odd[lag - 2] } else { 0.0 };
            let symmetric = (1.0 + reflection) * even[lag];
            let antisymmetric = (1.0 - reflection) * (odd[lag] - shifted);
            0.5 * (symmetric + antisymmetric)
        });
        Self(coefficients)
    }
}

fn validate_isp(isp: &[f64; ORDER]) -> Result<(), Error> {
    let roots = &isp[..ORDER - 1];
    if isp.iter().any(|value| !(-1.0 < *value && *value < 1.0))
        || roots.windows(2).any(|pair| pair[0] <= pair[1])
    {
        return Err(Error::InvalidIsp);
    }
    Ok(())
}

fn polynomial(roots: impl Iterator<Item = f64>) -> [f64; ORDER + 1] {
    let mut coefficients = [0.0; ORDER + 1];
    coefficients[0] = 1.0;
    for (index, root) in roots.enumerate() {
        // Multiply by (1 - 2q z^-1 + z^-2), in place from highest degree.
        for degree in (2..=2 * (index + 1)).rev() {
            coefficients[degree] +=
                coefficients[degree - 2] - 2.0 * root * coefficients[degree - 1];
        }
        coefficients[1] -= 2.0 * root;
    }
    coefficients
}

/// The core interpolates once per 64 samples, including the current ISP at
/// the end of the frame. The supported frame lengths use 4, 8 or 16 steps.
pub fn interpolate<const SUBFRAMES: usize>(
    previous: [f64; ORDER],
    current: [f64; ORDER],
) -> Result<[Predictor; SUBFRAMES], Error> {
    validate_isp(&previous)?;
    validate_isp(&current)?;
    Ok(std::array::from_fn(|index| {
        let weight = (index + 1) as f64 / SUBFRAMES as f64;
        let isp =
            std::array::from_fn(|root| previous[root] * (1.0 - weight) + current[root] * weight);
        Predictor::from_valid_isp(isp)
    }))
}

#[derive(Default)]
pub struct Synthesis {
    history: [f64; ORDER],
}

impl Synthesis {
    pub fn apply(
        &mut self,
        predictor: &Predictor,
        excitation: &[f64; SUBFRAME_SAMPLES],
    ) -> Result<[f64; SUBFRAME_SAMPLES], Error> {
        let mut samples = [0.0; ORDER + SUBFRAME_SAMPLES];
        samples[..ORDER].copy_from_slice(&self.history);
        for (index, &input) in excitation.iter().enumerate() {
            let predicted: f64 = predictor
                .coefficients()
                .iter()
                .zip(samples[index..index + ORDER].iter().rev())
                .map(|(coefficient, sample)| coefficient * sample)
                .sum();
            let output = input - predicted;
            if !output.is_finite() {
                return Err(Error::NonFiniteSample);
            }
            samples[index + ORDER] = output;
        }
        self.history.copy_from_slice(&samples[SUBFRAME_SAMPLES..]);
        let mut output = [0.0; SUBFRAME_SAMPLES];
        output.copy_from_slice(&samples[ORDER..]);
        Ok(output)
    }
}
