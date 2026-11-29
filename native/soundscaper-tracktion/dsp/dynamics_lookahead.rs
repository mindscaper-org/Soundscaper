/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Adapted from the lookahead envelope in Audacity 3.7.7, commit
 * 5ef610ed23260d6d648175735bb16b32536eb30b, and the Soundscaper live port.
 * SimpleCompressor / LookAheadGainReduction is Copyright (c) 2019 Daniel
 * Rudrich. See THIRD_PARTY_LICENSES.md.
 */

/// Scan the buffered detector and the new block backwards. Preserve the raw
/// detector history for the next block. Only the emitted prefix needs to be
/// written to the output scratch.
pub fn apply_lookahead(raw: &mut [f64], delay: usize, output: &mut [f64]) {
    if raw.len() != delay + output.len() { return; }
    if delay == 0 {
        for (target, &value) in output.iter_mut().zip(raw.iter()) { *target = value; }
        return;
    }
    let divisor = delay as f64;
    let mut next = 0.0;
    let mut step = 0.0;
    let mut transform = |sample: f64| {
        if sample > next {
            let adjusted = next;
            next += step;
            adjusted
        } else {
            step = -sample / divisor;
            next = sample + step;
            sample
        }
    };
    let (emitted, future) = unsafe { raw.split_at_unchecked(output.len()) };
    for &sample in future.iter().rev() { transform(sample); }
    for (&sample, value) in emitted.iter().zip(output.iter_mut()).rev() { *value = transform(sample); }
    // Source and destination overlap when lookahead exceeds this block.
    let storage = raw.as_mut_ptr();
    unsafe { core::ptr::copy(storage.add(output.len()), storage, delay) };
}

#[cfg(test)]
mod tests {
    use super::apply_lookahead;

    #[test]
    fn only_the_emitted_prefix_is_transformed_and_history_remains_raw() {
        let mut envelope = [0.0, -0.5, -1.0, -6.0, -0.25, 0.0, -8.0];
        let mut output = [0.0; 4];
        apply_lookahead(&mut envelope, 3, &mut output);
        assert!((output[1] + 2.0).abs() < 1e-12);
        assert!((output[2] + 4.0).abs() < 1e-12);
        assert_eq!(output[3], -6.0);
        assert_eq!(&envelope[..3], &[-0.25, 0.0, -8.0]);
    }
}
