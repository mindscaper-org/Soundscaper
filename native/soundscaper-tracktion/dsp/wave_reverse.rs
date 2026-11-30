// SPDX-License-Identifier: AGPL-3.0-only

use core::{ffi::c_void, mem::size_of, ptr, slice};

const MAX_FRAME_BYTES: usize = 32 * size_of::<f32>();

fn read_reversed_wave(
    destination: &mut [u8],
    offset: u64,
    file_bytes: u64,
    header_bytes: u64,
    frame_bytes: usize,
    mut read: impl FnMut(u64, &mut [u8]) -> bool,
) -> Option<usize> {
    let frame = frame_bytes as u64;
    if !(1..=MAX_FRAME_BYTES).contains(&frame_bytes)
        || file_bytes < header_bytes
        || (file_bytes - header_bytes) % frame != 0
    {
        return None;
    }
    let count = (destination.len() as u64).min(file_bytes.saturating_sub(offset)) as usize;
    let prefix = (count as u64).min(header_bytes.saturating_sub(offset)) as usize;
    if prefix != 0 && !read(offset, destination.get_mut(..prefix)?) {
        return None;
    }

    // A reader may start or finish inside an interleaved frame. Read those
    // edges separately so the caller's buffer cannot be overwritten.
    let mut scratch = [0; MAX_FRAME_BYTES];
    let mut written = prefix;
    while written < count {
        let position = offset + written as u64 - header_bytes;
        let within_frame = (position % frame) as usize;
        let remaining = count - written;
        if within_frame == 0 && remaining >= frame_bytes {
            let aligned = remaining / frame_bytes * frame_bytes;
            let output = destination.get_mut(written..written + aligned)?;
            if !read(file_bytes - position - aligned as u64, output) {
                return None;
            }
            let frames = aligned / frame_bytes;
            let samples = output.as_mut_ptr();
            for first in 0..frames / 2 {
                let last = frames - 1 - first;
                // Each pair consists of distinct complete frames in this read.
                unsafe {
                    ptr::swap_nonoverlapping(
                        samples.add(first * frame_bytes),
                        samples.add(last * frame_bytes),
                        frame_bytes,
                    );
                }
            }
            written += aligned;
        } else {
            let input = scratch.get_mut(..frame_bytes)?;
            if !read(file_bytes - (position / frame + 1) * frame, input) {
                return None;
            }
            let edge = remaining.min(frame_bytes - within_frame);
            let output = destination.get_mut(written..written + edge)?;
            let input = input.get(within_frame..within_frame + edge)?;
            for (target, &value) in output.iter_mut().zip(input) {
                *target = value;
            }
            written += edge;
        }
    }
    Some(count)
}

/// Read a view of the original WAVE in reverse frame order. The callback is
/// synchronous and fills the requested bounded range of the original file.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_read_reversed_wave(
    destination: *mut u8,
    length: usize,
    offset: u64,
    file_bytes: u64,
    header_bytes: u32,
    frame_bytes: u32,
    context: *mut c_void,
    read: extern "C" fn(*mut c_void, *mut u8, usize, u64) -> i32,
) -> i32 {
    if length == 0 {
        return 0;
    }
    if destination.is_null() || length > i32::MAX as usize {
        return -1;
    }
    read_reversed_wave(
        slice::from_raw_parts_mut(destination, length),
        offset,
        file_bytes,
        u64::from(header_bytes),
        frame_bytes as usize,
        |position, output| {
            read(context, output.as_mut_ptr(), output.len(), position) == output.len() as i32
        },
    )
    .map_or(-1, |read| read as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reverse_wave_preserves_headers_interleaved_channels_and_partial_requests() {
        let header = *b"RF64";
        let frames = [
            [1, 2, 3, 4, 5, 6, 7, 8],
            [11, 12, 13, 14, 15, 16, 17, 18],
            [21, 22, 23, 24, 25, 26, 27, 28],
        ];
        let source: Vec<_> = header.into_iter().chain(frames.into_iter().flatten()).collect();
        let expected: Vec<_> = header.into_iter().chain(frames.into_iter().rev().flatten()).collect();
        for offset in 0..=source.len() {
            for length in 0..=source.len() + 1 {
                let mut output = vec![0; length];
                let count = read_reversed_wave(
                    &mut output,
                    offset as u64,
                    source.len() as u64,
                    4,
                    8,
                    |position, bytes| {
                        let at = position as usize;
                        bytes.copy_from_slice(&source[at..at + bytes.len()]);
                        true
                    },
                )
                .unwrap();
                assert_eq!(count, length.min(source.len() - offset));
                assert_eq!(&output[..count], &expected[offset..offset + count]);
                assert!(output[count..].iter().all(|&value| value == 0));
            }
        }
    }

    #[test]
    fn reverse_wave_uses_one_forward_range_for_an_aligned_block() {
        let mut output = [0; 64];
        let mut reads = Vec::new();
        let size = (1u64 << 33) + 80;
        let count = read_reversed_wave(&mut output, 80 + 120, size, 80, 8, |position, bytes| {
            reads.push((position, bytes.len()));
            true
        });
        assert_eq!(count, Some(64));
        assert_eq!(reads, [(size - 120 - 64, 64)]);
        assert_eq!(read_reversed_wave(&mut output, 80, size, 80, 8, |_, _| false), None);
    }
}
