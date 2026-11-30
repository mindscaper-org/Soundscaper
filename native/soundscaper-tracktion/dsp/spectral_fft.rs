// SPDX-License-Identifier: GPL-3.0-only

use core::f64::consts::TAU;

extern "C" {
    fn cos(angle: f64) -> f64;
    fn sin(angle: f64) -> f64;
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Complex {
    pub(crate) real: f64,
    pub(crate) imaginary: f64,
}

pub(crate) fn twiddles(roots: &mut [Complex]) {
    let size = (roots.len() * 2) as f64;
    for (index, root) in roots.iter_mut().enumerate() {
        let angle = -TAU * index as f64 / size;
        *root = Complex { real: unsafe { cos(angle) }, imaginary: unsafe { sin(angle) } };
    }
}

pub(crate) fn multiply(a: Complex, b: Complex) -> Complex {
    Complex {
        real: a.real * b.real - a.imaginary * b.imaginary,
        imaginary: a.real * b.imaginary + a.imaginary * b.real,
    }
}

pub(crate) fn fft(values: &mut [Complex], roots: &[Complex], inverse: bool) {
    let bits = values.len().trailing_zeros();
    for index in 0..values.len() {
        let reversed = index.reverse_bits() >> (usize::BITS - bits);
        if reversed > index {
            // Both indices have at most log2(length) bits for a power-of-two FFT.
            unsafe { core::ptr::swap(values.as_mut_ptr().add(index), values.as_mut_ptr().add(reversed)); }
        }
    }
    let mut width = 2;
    while width <= values.len() {
        let stride = roots.len() * 2 / width;
        for butterflies in values.chunks_exact_mut(width) {
            let (left, right) = butterflies.split_at_mut(width / 2);
            for (index, (low, high)) in left.iter_mut().zip(right).enumerate() {
                // Each stage uses at most the first half of the matching root table.
                let mut root = unsafe { *roots.get_unchecked(index * stride) };
                if inverse { root.imaginary = -root.imaginary; }
                let p = multiply(root, *high);
                *high = Complex { real: low.real - p.real, imaginary: low.imaginary - p.imaginary };
                low.real += p.real;
                low.imaginary += p.imaginary;
            }
        }
        width *= 2;
    }
    if inverse {
        let divisor = values.len() as f64;
        for value in values { value.real /= divisor; value.imaginary /= divisor; }
    }
}
