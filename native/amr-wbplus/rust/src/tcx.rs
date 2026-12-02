// SPDX-License-Identifier: AGPL-3.0-only

//! TCX target reconstruction from a de-shaped spectrum (TS 26.290 §6.1.2).

use std::{f64::consts::FRAC_PI_2, fmt};

use crate::spectrum::{FrameLength, PackedSpectrum};

const MAX_OVERLAP: usize = FrameLength::Tcx1024.core_samples() / 8;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    Length,
    GainIndex,
    NonFiniteResponse,
}

impl fmt::Display for Error {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Length => out.write_str("spectrum length differs from the TCX frame length"),
            Self::GainIndex => out.write_str("TCX gain index exceeds seven bits"),
            Self::NonFiniteResponse => out.write_str("nonfinite ACELP zero-input response"),
        }
    }
}

impl std::error::Error for Error {}

pub struct Target {
    tail: [f64; MAX_OVERLAP],
    fade_in: usize,
}

impl Default for Target {
    fn default() -> Self {
        Self {
            tail: [0.0; MAX_OVERLAP],
            fade_in: 0,
        }
    }
}

impl Target {
    /// Replace the previous overlap with the unwindowed zero-input response
    /// from the ACELP weighting filter and synthesis filter (TS 26.290 §5.3.5.3).
    pub fn after_acelp(&mut self, response: &[f32; MAX_OVERLAP]) -> Result<(), Error> {
        if response.iter().any(|sample| !sample.is_finite()) {
            return Err(Error::NonFiniteResponse);
        }
        let half = MAX_OVERLAP / 2;
        self.tail = std::array::from_fn(|index| {
            let taper = (MAX_OVERLAP - index).min(half) as f64 / half as f64;
            f64::from(response[index]) * taper
        });
        self.fade_in = 0;
        Ok(())
    }

    /// Returns the weighted target before the inverse perceptual filter.
    pub fn decode(
        &mut self,
        length: FrameLength,
        spectrum: &PackedSpectrum,
        gain_index: u8,
    ) -> Result<Vec<f32>, Error> {
        if spectrum.coefficients().len() != length.transform_samples() {
            return Err(Error::Length);
        }
        if gain_index > 127 {
            return Err(Error::GainIndex);
        }
        let mut target = spectrum.inverse_real();
        let rms =
            (target.iter().map(|sample| sample * sample).sum::<f64>() / target.len() as f64).sqrt();
        if rms != 0.0 {
            let gain = 10.0_f64.powf(f64::from(gain_index) / 28.0) / (4.0 * rms);
            for sample in &mut target {
                *sample *= gain;
            }
        }

        let (core, overlap) = target.split_at_mut(length.core_samples());
        for (index, sample) in core[..self.fade_in].iter_mut().enumerate() {
            *sample *= (FRAC_PI_2 * index as f64 / self.fade_in as f64).sin();
        }
        for (sample, tail) in core.iter_mut().zip(self.tail) {
            *sample += tail;
        }
        self.tail.fill(0.0);
        for (index, (&sample, tail)) in overlap.iter().zip(&mut self.tail).enumerate() {
            *tail = sample * (FRAC_PI_2 * index as f64 / overlap.len() as f64).cos();
        }
        self.fade_in = overlap.len();
        Ok(core.iter().map(|&sample| sample as f32).collect())
    }
}
