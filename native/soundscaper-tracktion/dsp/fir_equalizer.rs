/*
 * SPDX-License-Identifier: GPL-3.0-only
 * Tracktion partitioned FIR equalization. The kernel and output clock follow
 * Soundscaper's GPLv3 adaptation of Audacity 3.7.7 EqualizationFilter.cpp
 * (5ef610ed23260d6d648175735bb16b32536eb30b, GPL-2.0-or-later upstream).
 */

use core::{f64::consts::TAU, slice};
use crate::graphic_eq_curve::{BANDS, GraphicEnvelope};

const PARTITION: usize = 128;
const FFT: usize = PARTITION * 2;
const BINS: usize = PARTITION + 1;
const DESIGN_FFT: usize = 16_384;

extern "C" {
    fn cos(angle: f64) -> f64;
    fn sin(angle: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
    fn log(value: f64) -> f64;
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Complex {
    real: f64,
    imaginary: f64,
}

#[repr(C)]
pub struct FirPlane {
    input: [f64; PARTITION],
    overlap: [f64; PARTITION],
    queue: [f32; FFT],
}

#[repr(C)]
pub struct FirStream {
    fill: usize,
    history_index: usize,
    history_size: usize,
    discard: usize,
    queue_index: usize,
    queue_size: usize,
    started: bool,
}

#[repr(C)]
pub struct CurvePoint {
    frequency: f64,
    gain: f64,
}

fn twiddles(roots: &mut [Complex]) {
    let size = (roots.len() * 2) as f64;
    for (index, root) in roots.iter_mut().enumerate() {
        let angle = -TAU * index as f64 / size;
        *root = Complex { real: unsafe { cos(angle) }, imaginary: unsafe { sin(angle) } };
    }
}

fn multiply(a: Complex, b: Complex) -> Complex {
    Complex {
        real: a.real * b.real - a.imaginary * b.imaginary,
        imaginary: a.real * b.imaginary + a.imaginary * b.real,
    }
}

fn fft(values: &mut [Complex], roots: &[Complex], inverse: bool) {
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

pub type Spectrum = [Complex; BINS];
pub type PlaybackRoots = [Complex; PARTITION];

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_fir_roots(roots: &mut PlaybackRoots) { twiddles(roots); }

/// The control thread owns the design workspace and output coefficients. The
/// caller allocates ceil(length / 128) spectra with a validated odd tap count.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_graphic_eq_kernel(
    output: *mut Spectrum,
    design: &mut [Complex; DESIGN_FFT],
    roots: &mut [Complex; DESIGN_FFT / 2],
    rate: f64,
    length: usize,
    bands: &[f64; BANDS],
    interpolation: usize,
) {
    if !valid_geometry(rate, length) { return; }
    let envelope = GraphicEnvelope::new(rate / 2.0, bands, interpolation);
    let partitions = unsafe { slice::from_raw_parts_mut(output, length.div_ceil(PARTITION)) };
    prepare_fir_kernel(partitions, design, roots, rate, length, &|frequency| envelope.gain(frequency));
}

/// Points are validated, unique and sorted by frequency in the Tracktion insert.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_filter_curve_kernel(
    output: *mut Spectrum,
    design: &mut [Complex; DESIGN_FFT],
    roots: &mut [Complex; DESIGN_FFT / 2],
    rate: f64,
    length: usize,
    points: *const CurvePoint,
    point_count: usize,
    linear: bool,
) {
    if !valid_geometry(rate, length) { return; }
    let points = if point_count == 0 { &[] } else { unsafe { slice::from_raw_parts(points, point_count) } };
    let partitions = unsafe { slice::from_raw_parts_mut(output, length.div_ceil(PARTITION)) };
    prepare_fir_kernel(partitions, design, roots, rate, length, &|frequency| curve_gain(points, frequency, linear));
}

fn valid_geometry(rate: f64, length: usize) -> bool {
    rate.is_finite() && rate >= 8_000.0 && (21..=8191).contains(&length) && length % 2 == 1
}

fn curve_gain(points: &[CurvePoint], frequency: f64, linear: bool) -> f64 {
    let at = if linear { frequency } else { frequency.max(20.0) };
    let right = points.partition_point(|point| point.frequency <= at);
    match (right.checked_sub(1).and_then(|left| points.get(left)), points.get(right)) {
        (Some(low), Some(high)) => {
            let coordinate = |value: f64| if linear { value } else { unsafe { log(value.max(1.0)) } };
            let amount = (coordinate(at) - coordinate(low.frequency))
                / (coordinate(high.frequency) - coordinate(low.frequency));
            low.gain + (high.gain - low.gain) * amount
        }
        (Some(point), None) | (None, Some(point)) => point.gain,
        (None, None) => 0.0,
    }
}

fn prepare_fir_kernel(
    partitions: &mut [Spectrum], design: &mut [Complex; DESIGN_FFT], roots: &mut [Complex; DESIGN_FFT / 2],
    rate: f64, length: usize, gain_at: &dyn Fn(f64) -> f64,
) {
    twiddles(roots);
    let half = DESIGN_FFT / 2;
    for bin in 0..=half {
        let db = gain_at(bin as f64 * rate / DESIGN_FFT as f64);
        let point = Complex { real: unsafe { pow(10.0, db / 20.0) }, imaginary: 0.0 };
        unsafe {
            *design.get_unchecked_mut(bin) = point;
            if bin > 0 && bin < half { *design.get_unchecked_mut(DESIGN_FFT - bin) = point; }
        }
    }
    fft(design, roots, true);
    let center = (length - 1) / 2;
    let mut spectrum = [Complex::default(); FFT];
    for (index, partition) in partitions.iter_mut().enumerate() {
        spectrum.fill(Complex::default());
        let start = index * PARTITION;
        let end = (start + PARTITION).min(length);
        for (value, tap) in spectrum.iter_mut().zip(start..end) {
            let source = (tap + DESIGN_FFT - center) % DESIGN_FFT;
            let angle = TAU * tap as f64 / (length - 1) as f64;
            let window = 0.42 - 0.5 * unsafe { cos(angle) } + 0.08 * unsafe { cos(2.0 * angle) };
            // The original insert partitions a float PCM impulse response.
            value.real = f64::from((unsafe { design.get_unchecked(source) }.real * window) as f32);
        }
        fft(&mut spectrum, roots, false);
        partition.copy_from_slice(&spectrum[..BINS]);
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_reset_fir(
    stream: &mut FirStream, planes: *mut FirPlane, width: usize, filter_length: usize,
) {
    *stream = FirStream { fill: 0, history_index: 0, history_size: 0,
        discard: (filter_length - 1) / 2, queue_index: 0, queue_size: 0, started: false };
    for plane in unsafe { slice::from_raw_parts_mut(planes, width) } { plane.overlap.fill(0.0); }
}

fn convolve_partition(stream: &FirStream, plane: &mut FirPlane, history: &mut [Spectrum],
    kernel: &[Spectrum], roots: &PlaybackRoots) {
    // The stream advances its cursor and size inside the prepared partition count.
    let mut input = [Complex::default(); FFT];
    for (bin, &sample) in input.iter_mut().zip(&plane.input) { bin.real = sample; }
    fft(&mut input, roots, false);
    unsafe { history.get_unchecked_mut(stream.history_index) }.copy_from_slice(&input[..BINS]);

    let mut accumulation = [Complex::default(); FFT];
    let (positive, negative) = accumulation.split_at_mut(BINS);
    let mut age = stream.history_index;
    for response in kernel.iter().take(stream.history_size) {
        let analysis = unsafe { history.get_unchecked(age) };
        for ((sum, &sample), &coefficient) in positive.iter_mut().zip(analysis).zip(response) {
            let value = multiply(sample, coefficient);
            sum.real += value.real;
            sum.imaginary += value.imaginary;
        }
        age = if age == 0 { history.len() - 1 } else { age - 1 };
    }
    // Real PCM has conjugate symmetric spectra. Recreate the negative bins
    // after accumulating each positive bin once.
    for (mirror, value) in negative.iter_mut().zip(positive[1..PARTITION].iter().rev()) {
        *mirror = Complex { real: value.real, imaginary: -value.imaginary };
    }
    fft(&mut accumulation, roots, true);
    let skip = stream.discard.min(PARTITION);
    let mut write = stream.queue_index + stream.queue_size;
    for (value, previous) in accumulation.iter().zip(&plane.overlap).skip(skip) {
        plane.queue[write % FFT] = (value.real + previous) as f32;
        write += 1;
    }
    for (old, next) in plane.overlap.iter_mut().zip(&accumulation[PARTITION..]) { *old = next.real; }
}

/// Uses the same input/output clock on all channels, independent of host block
/// size. The insert owns one history per prepared channel and a shared kernel.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_process_fir(
    stream: &mut FirStream, planes: *mut FirPlane, history: *mut Spectrum,
    kernel: *const Spectrum, part_count: usize, roots: &PlaybackRoots,
    channels: *const *mut f32, width: usize, start: usize, frames: usize,
) {
    if part_count == 0 || width == 0 { return; }
    let planes = unsafe { slice::from_raw_parts_mut(planes, width) };
    let history = unsafe { slice::from_raw_parts_mut(history, width * part_count) };
    let kernel = unsafe { slice::from_raw_parts(kernel, part_count) };
    let channels = unsafe { slice::from_raw_parts(channels, width) };
    for frame in start..start + frames {
        for (plane, &channel) in planes.iter_mut().zip(channels) {
            // Every full input block resets fill before the next frame arrives.
            unsafe { *plane.input.get_unchecked_mut(stream.fill) = f64::from(*channel.add(frame)); }
        }
        stream.fill += 1;
        if stream.fill == PARTITION {
            stream.history_index += 1;
            if stream.history_index == part_count { stream.history_index = 0; }
            stream.history_size = (stream.history_size + 1).min(part_count);
            for (plane, channel_history) in planes.iter_mut().zip(history.chunks_exact_mut(part_count)) {
                convolve_partition(stream, plane, channel_history, kernel, roots);
            }
            let skip = stream.discard.min(PARTITION);
            stream.discard -= skip;
            stream.queue_size += PARTITION - skip;
            stream.started |= stream.queue_size >= PARTITION;
            stream.fill = 0;
        }
        for (plane, &channel) in planes.iter().zip(channels) {
            unsafe { *channel.add(frame) = if stream.started { *plane.queue.get_unchecked(stream.queue_index) } else { 0.0 } };
        }
        if stream.started {
            stream.queue_index = (stream.queue_index + 1) % FFT;
            stream.queue_size -= 1;
        }
    }
}
