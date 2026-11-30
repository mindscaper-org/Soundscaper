// SPDX-License-Identifier: AGPL-3.0-only

use core::cell::UnsafeCell;
use core::mem::{size_of, MaybeUninit};
use core::ptr;
use core::sync::atomic::{AtomicBool, AtomicU32, Ordering};

const BLOCK: usize = 128;
const CAPACITY: usize = 128;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct EffectBlock {
    generation: u32,
    sequence: u32,
    left: [f32; BLOCK],
    right: [f32; BLOCK],
}

impl EffectBlock {
    const SILENCE: Self = Self { generation: 0, sequence: 0, left: [0.0; BLOCK], right: [0.0; BLOCK] };
}

struct Ring {
    head: AtomicU32,
    tail: AtomicU32,
    slots: [UnsafeCell<MaybeUninit<EffectBlock>>; CAPACITY],
}

impl Ring {
    fn new() -> Self {
        Self { head: AtomicU32::new(0), tail: AtomicU32::new(0), slots: [const { UnsafeCell::new(MaybeUninit::uninit()) }; CAPACITY] }
    }

    // One producer owns the unpublished head. The acquired tail confirms the
    // consumer has finished copying this slot before the producer reuses it.
    fn push(&self, block: EffectBlock) {
        let head = self.head.load(Ordering::Relaxed);
        let tail = self.tail.load(Ordering::Acquire);
        if head.wrapping_sub(tail) < CAPACITY as u32 {
            let slot = &self.slots[head as usize % CAPACITY];
            unsafe { (*slot.get()).write(block) };
            self.head.store(head.wrapping_add(1), Ordering::Release);
        }
    }

    // The consumer inspects only published slots. It can leave a future block
    // at the front of the queue until its output time arrives.
    fn consume(&self, read: impl FnOnce(&EffectBlock) -> bool) -> bool {
        let tail = self.tail.load(Ordering::Relaxed);
        if tail == self.head.load(Ordering::Acquire) {
            return false;
        }
        let slot = &self.slots[tail as usize % CAPACITY];
        if !read(unsafe { (*slot.get()).assume_init_ref() }) {
            return false;
        }
        self.tail.store(tail.wrapping_add(1), Ordering::Release);
        true
    }
}

struct AudioState {
    generation: u32,
    sequence: u32,
    offset: usize,
    warmup: u32,
    input: EffectBlock,
    output: EffectBlock,
}

pub struct LiveEffectQueue {
    generation: AtomicU32,
    delay: u32,
    strict: bool,
    missed_deadline: AtomicBool,
    audio: UnsafeCell<AudioState>,
    input: Ring,
    output: Ring,
}

// A Tracktion effect has one graph callback and one control-thread service.
// They own opposite ends of each ring. Only the callback touches AudioState.
unsafe impl Sync for LiveEffectQueue {}

impl LiveEffectQueue {
    fn new(delay: u32, strict: bool) -> Self {
        Self {
            generation: AtomicU32::new(0), delay, strict, missed_deadline: AtomicBool::new(false),
            audio: UnsafeCell::new(AudioState { generation: 0, sequence: 0, offset: 0, warmup: delay,
                input: EffectBlock::SILENCE, output: EffectBlock::SILENCE }),
            input: Ring::new(), output: Ring::new(),
        }
    }

    fn begin_epoch(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
    }

    fn take_input(&self) -> Option<EffectBlock> {
        let generation = self.generation.load(Ordering::Acquire);
        let mut next = None;
        while self.input.consume(|block| {
            if block.generation != generation {
                return (block.generation.wrapping_sub(generation) as i32) < 0;
            }
            next = Some(*block);
            true
        }) {
            if next.is_some() {
                break;
            }
        }
        next
    }

    fn complete(&self, block: EffectBlock) {
        if block.generation == self.generation.load(Ordering::Acquire) {
            self.output.push(block);
        }
    }

    fn read_output(&self, generation: u32, sequence: u32) -> Option<EffectBlock> {
        let mut output = None;
        while self.output.consume(|block| {
            if block.generation != generation {
                // A callback that started before a seek must leave any new
                // generation's results for the following callback.
                return (block.generation.wrapping_sub(generation) as i32) < 0;
            }
            if block.sequence == sequence {
                output = Some(*block);
            }
            (block.sequence.wrapping_sub(sequence) as i32) <= 0
        }) {
            if output.is_some() {
                break;
            }
        }
        output
    }

    unsafe fn process(&self, mut left: *mut f32, mut right: *mut f32, mut frames: usize) {
        let audio = &mut *self.audio.get();
        let generation = self.generation.load(Ordering::Acquire);
        if audio.generation != generation {
            audio.generation = generation;
            audio.sequence = 0;
            audio.offset = 0;
            audio.warmup = self.delay;
        }
        while frames != 0 {
            if audio.offset == 0 {
                audio.output = if audio.warmup == 0 {
                    self.read_output(generation, audio.sequence.wrapping_sub(self.delay)).unwrap_or_else(|| {
                        if self.strict && generation == self.generation.load(Ordering::Acquire) {
                            self.missed_deadline.store(true, Ordering::Release);
                        }
                        EffectBlock::SILENCE
                    })
                } else {
                    audio.warmup -= 1;
                    EffectBlock::SILENCE
                };
            }
            let count = frames.min(BLOCK - audio.offset);
            ptr::copy_nonoverlapping(left, audio.input.left.as_mut_ptr().add(audio.offset), count);
            ptr::copy_nonoverlapping(right, audio.input.right.as_mut_ptr().add(audio.offset), count);
            ptr::copy_nonoverlapping(audio.output.left.as_ptr().add(audio.offset), left, count);
            ptr::copy_nonoverlapping(audio.output.right.as_ptr().add(audio.offset), right, count);
            frames -= count;
            left = left.add(count);
            right = right.add(count);
            audio.offset += count;
            if audio.offset == BLOCK {
                audio.input.generation = generation;
                audio.input.sequence = audio.sequence;
                self.input.push(audio.input);
                audio.sequence = audio.sequence.wrapping_add(1);
                audio.offset = 0;
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn soundscaper_live_effect_queue_bytes() -> usize {
    size_of::<LiveEffectQueue>()
}

// Native code allocates suitably aligned storage before making the slot
// visible to either thread. It releases it after the graph and service stop.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_live_effect_queue_init(queue: *mut LiveEffectQueue, delay_blocks: u32, strict: bool) {
    queue.write(LiveEffectQueue::new(delay_blocks, strict));
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_live_effect_missed_deadline(queue: *const LiveEffectQueue) -> bool {
    (*queue).missed_deadline.load(Ordering::Acquire)
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_live_effect_begin_epoch(queue: *const LiveEffectQueue) {
    (*queue).begin_epoch();
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_live_effect_process(queue: *const LiveEffectQueue, left: *mut f32, right: *mut f32, frames: usize) {
    (*queue).process(left, right, frames);
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_live_effect_take_input(queue: *const LiveEffectQueue, block: *mut EffectBlock) -> bool {
    if let Some(input) = (*queue).take_input() {
        block.write(input);
        true
    } else {
        false
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_live_effect_complete(queue: *const LiveEffectQueue, block: *const EffectBlock) {
    (*queue).complete(*block);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn audio(queue: &LiveEffectQueue, count: usize, input: f32) -> Vec<f32> {
        let mut left = vec![input; count];
        let mut right = vec![-input; count];
        unsafe { queue.process(left.as_mut_ptr(), right.as_mut_ptr(), count) };
        assert_eq!(right, left.iter().map(|sample| -sample).collect::<Vec<_>>());
        left
    }

    fn double(queue: &LiveEffectQueue) -> usize {
        let mut count = 0;
        while let Some(mut block) = queue.take_input() {
            for sample in block.left.iter_mut().chain(block.right.iter_mut()) {
                *sample *= 2.0;
            }
            queue.complete(block);
            count += 1;
        }
        count
    }

    #[test]
    fn emits_the_exact_buffered_delay_across_device_block_boundaries() {
        let queue = LiveEffectQueue::new(2, false);
        assert_eq!(audio(&queue, 65, 0.25), vec![0.0; 65]);
        assert_eq!(double(&queue), 0);
        assert_eq!(audio(&queue, 127, 0.5), vec![0.0; 127]);
        assert_eq!(double(&queue), 1);
        let output = audio(&queue, 144, 0.75);
        assert_eq!(&output[..64], &[0.0; 64]);
        assert_eq!(&output[64..129], &[0.5; 65]);
        assert_eq!(&output[129..], &[1.0; 15]);
    }

    #[test]
    fn drops_late_packets_and_preserves_the_following_on_time_packet() {
        let queue = LiveEffectQueue::new(2, false);
        for value in [1.0, 2.0, 3.0] {
            assert_eq!(audio(&queue, BLOCK, value), vec![0.0; BLOCK]);
        }
        assert_eq!(double(&queue), 3);
        assert_eq!(audio(&queue, BLOCK, 4.0), vec![4.0; BLOCK]);
        assert_eq!(audio(&queue, BLOCK, 5.0), vec![6.0; BLOCK]);
    }

    #[test]
    fn strict_input_clock_reports_a_missing_reply_after_warmup() {
        let queue = LiveEffectQueue::new(2, true);
        for value in [1.0, 2.0] {
            assert_eq!(audio(&queue, BLOCK, value), vec![0.0; BLOCK]);
            assert!(!queue.missed_deadline.load(Ordering::Acquire));
        }
        assert_eq!(audio(&queue, BLOCK, 3.0), vec![0.0; BLOCK]);
        assert!(queue.missed_deadline.load(Ordering::Acquire));
    }

    #[test]
    fn seeks_clear_partial_input_and_discard_old_results_still_in_flight() {
        let queue = LiveEffectQueue::new(2, false);
        audio(&queue, BLOCK + 17, 0.25);
        let stale = queue.take_input().unwrap();
        audio(&queue, BLOCK, 0.5);
        assert_eq!(double(&queue), 1);
        queue.begin_epoch();
        queue.complete(stale);
        assert!(queue.take_input().is_none());
        assert_eq!(audio(&queue, BLOCK, 0.75), vec![0.0; BLOCK]);
        assert_eq!(double(&queue), 1);
        assert_eq!(audio(&queue, BLOCK, 1.0), vec![0.0; BLOCK]);
        assert_eq!(audio(&queue, BLOCK, 1.0), vec![1.5; BLOCK]);
    }

    #[test]
    fn progresses_after_the_ring_fills_and_wraps() {
        let queue = LiveEffectQueue::new(2, false);
        for _ in 0..3 * CAPACITY {
            assert_eq!(audio(&queue, BLOCK, 1.0), vec![0.0; BLOCK]);
        }
        assert_eq!(double(&queue), CAPACITY);
        assert_eq!(audio(&queue, BLOCK, 2.0), vec![0.0; BLOCK]);
        assert_eq!(double(&queue), 1);
        assert_eq!(audio(&queue, BLOCK, 3.0), vec![0.0; BLOCK]);
        assert_eq!(audio(&queue, BLOCK, 4.0), vec![4.0; BLOCK]);
    }

    #[test]
    fn transfers_wrapping_stereo_blocks_across_the_audio_and_service_threads() {
        let queue = LiveEffectQueue::new(2, false);
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let mut total = 0;
                for _ in 0..2 * CAPACITY {
                    barrier.wait();
                    total += double(&queue);
                    barrier.wait();
                }
                assert_eq!(total, 2 * CAPACITY);
            });
            let mut mismatch = None;
            for index in 0..2 * CAPACITY {
                let mut left = [index as f32; BLOCK];
                let mut right = [-(index as f32); BLOCK];
                unsafe { queue.process(left.as_mut_ptr(), right.as_mut_ptr(), BLOCK) };
                barrier.wait();
                barrier.wait();
                let expected = index.saturating_sub(2) as f32 * 2.0;
                if left != [expected; BLOCK] || right != [-expected; BLOCK] {
                    mismatch.get_or_insert(index);
                }
            }
            assert_eq!(mismatch, None);
        });
    }
}
