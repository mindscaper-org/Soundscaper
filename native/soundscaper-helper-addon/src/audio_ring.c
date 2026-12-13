/* SPDX-License-Identifier: AGPL-3.0-only */

#include "audio_ring.h"

#include <stdlib.h>
#include <string.h>

#define SOUNDSCAPER_RING_BLOCKS 32u

int soundscaper_ring_init(soundscaper_sample_ring *ring, uint32_t frames, uint32_t channels)
{
	return soundscaper_ring_init_with_minimum(ring, frames, channels, 0u);
}

int soundscaper_ring_init_with_minimum(soundscaper_sample_ring *ring, uint32_t frames,
	uint32_t channels, uint32_t minimum_frames)
{
	if (ring == NULL || frames == 0u || channels == 0u) return 0;
	uint32_t capacity = 1u;
	const uint32_t buffered_frames = frames * SOUNDSCAPER_RING_BLOCKS;
	const uint32_t wanted = (buffered_frames < minimum_frames ? minimum_frames : buffered_frames) * channels;
	while (capacity < wanted) capacity <<= 1u;
	ring->samples = calloc(capacity, sizeof(float));
	if (ring->samples == NULL) return 0;
	ring->capacity = capacity;
	ring->mask = capacity - 1u;
	ring->frame_samples = channels;
	atomic_init(&ring->read, 0u);
	atomic_init(&ring->write, 0u);
	return 1;
}

void soundscaper_ring_release(soundscaper_sample_ring *ring)
{
	if (ring == NULL) return;
	free(ring->samples);
	ring->samples = NULL;
}

uint32_t soundscaper_ring_available(const soundscaper_sample_ring *ring)
{
	const uint32_t write = atomic_load_explicit(&ring->write, memory_order_acquire);
	const uint32_t read = atomic_load_explicit(&ring->read, memory_order_relaxed);
	return write - read;
}

static uint32_t space_at(const soundscaper_sample_ring *ring, uint32_t write)
{
	const uint32_t read = atomic_load_explicit(&ring->read, memory_order_acquire);
	return ring->capacity - (write - read);
}

uint32_t soundscaper_ring_space(const soundscaper_sample_ring *ring)
{
	return space_at(ring, atomic_load_explicit(&ring->write, memory_order_relaxed));
}

uint32_t soundscaper_ring_push(soundscaper_sample_ring *ring, const float *source, uint32_t count)
{
	const uint32_t write = atomic_load_explicit(&ring->write, memory_order_relaxed);
	const uint32_t space = space_at(ring, write);
	uint32_t moved = count < space ? count : space;
	moved -= moved % ring->frame_samples;
	for (uint32_t index = 0u; index < moved; index += 1u) {
		ring->samples[(write + index) & ring->mask] = source[index];
	}
	atomic_store_explicit(&ring->write, write + moved, memory_order_release);
	return moved;
}

static void write_interleaved_bytes(soundscaper_sample_ring *ring, uint32_t write,
	size_t byte_in_sample, const uint8_t *source, size_t count)
{
	const size_t offset = (write & ring->mask) * sizeof(float) + byte_in_sample;
	const size_t contiguous = ring->capacity * sizeof(float) - offset;
	const size_t head_bytes = count < contiguous ? count : contiguous;
	const size_t tail_bytes = count - head_bytes;
	uint8_t *destination = (uint8_t *)ring->samples;
	if (source == NULL) {
		memset(destination + offset, 0, head_bytes);
		memset(destination, 0, tail_bytes);
	} else {
		memcpy(destination + offset, source, head_bytes);
		memcpy(destination, source + head_bytes, tail_bytes);
	}
}

uint32_t soundscaper_ring_push_interleaved(soundscaper_sample_ring *ring,
	const void *source, uint32_t frames, uint32_t source_stride)
{
	const uint32_t channels = ring->frame_samples;
	const uint32_t write = atomic_load_explicit(&ring->write, memory_order_relaxed);
	const uint32_t space = space_at(ring, write) / channels;
	const uint32_t moved = frames < space ? frames : space;
	const uint8_t *bytes = source;
	const size_t frame_bytes = channels * sizeof(float);
	if (moved == 0u) return 0u;
	if (bytes == NULL || source_stride == frame_bytes) {
		write_interleaved_bytes(ring, write, 0u, bytes, moved * frame_bytes);
	} else {
		for (uint32_t frame = 0u; frame < moved; ++frame) {
			write_interleaved_bytes(ring, write + frame * channels, 0u,
				bytes + (size_t)frame * source_stride, frame_bytes);
		}
	}
	atomic_store_explicit(&ring->write, write + moved * channels, memory_order_release);
	return moved;
}

static void write_wrapped_interleaved_bytes(soundscaper_sample_ring *ring, uint32_t write,
	const uint8_t *source, uint32_t source_capacity, uint32_t source_offset, size_t count)
{
	const size_t remaining = source_capacity - source_offset;
	const size_t first = count < remaining ? count : remaining;
	write_interleaved_bytes(ring, write, 0u, source + source_offset, first);
	if (first < count) {
		write_interleaved_bytes(ring, write + (uint32_t)(first / sizeof(float)),
			first % sizeof(float), source, count - first);
	}
}

uint32_t soundscaper_ring_push_interleaved_wrapped(soundscaper_sample_ring *ring,
	const void *source, uint32_t source_capacity, uint32_t source_offset,
	uint32_t frames, uint32_t source_stride)
{
	const uint32_t channels = ring->frame_samples;
	const uint32_t write = atomic_load_explicit(&ring->write, memory_order_relaxed);
	const uint32_t space = space_at(ring, write) / channels;
	const uint32_t moved = frames < space ? frames : space;
	const size_t frame_bytes = channels * sizeof(float);
	if (moved == 0u) return 0u;
	if (source_stride == frame_bytes) {
		write_wrapped_interleaved_bytes(ring, write, source, source_capacity, source_offset, moved * frame_bytes);
	} else {
		for (uint32_t frame = 0u; frame < moved; ++frame) {
			write_wrapped_interleaved_bytes(ring, write + frame * channels,
				source, source_capacity, source_offset, frame_bytes);
			const uint32_t remaining = source_capacity - source_offset;
			source_offset = source_stride < remaining ? source_offset + source_stride : source_stride - remaining;
		}
	}
	atomic_store_explicit(&ring->write, write + moved * channels, memory_order_release);
	return moved;
}

static uint32_t first_stereo_span(const soundscaper_sample_ring *ring, uint32_t offset, uint32_t frames)
{
	const uint32_t contiguous = (ring->capacity - offset) / 2u;
	return frames < contiguous ? frames : contiguous;
}

static void interleave_stereo(float *samples, const float *left, const float *right, uint32_t frames)
{
	for (uint32_t frame = 0u; frame < frames; ++frame) {
		samples[2u * frame] = left[frame];
		samples[2u * frame + 1u] = right[frame];
	}
}

static void deinterleave_stereo(const float *samples, float *left, float *right, uint32_t frames)
{
	for (uint32_t frame = 0u; frame < frames; ++frame) {
		left[frame] = samples[2u * frame];
		right[frame] = samples[2u * frame + 1u];
	}
}

static inline void interleave_surround(float *samples, const float *const *source,
	uint32_t first, uint32_t end, uint32_t channels)
{
	for (uint32_t frame = first; frame < end; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			samples[channel] = source[channel][frame];
		}
		samples += channels;
	}
}

static inline void push_surround(soundscaper_sample_ring *ring, uint32_t write,
	const float *const *source, uint32_t frames, uint32_t channels)
{
	const uint32_t offset = write & ring->mask;
	const uint32_t contiguous = ring->capacity - offset;
	uint32_t first = contiguous / channels;
	if (first > frames) first = frames;
	interleave_surround(ring->samples + offset, source, 0u, first, channels);
	if (first == frames) return;
	uint32_t next = write + first * channels;
	// Only the frame split by the ring boundary needs per-sample wrapping.
	if ((next & ring->mask) != 0u) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			ring->samples[next++ & ring->mask] = source[channel][first];
		}
		++first;
	}
	interleave_surround(ring->samples + (next & ring->mask), source, first, frames, channels);
}

uint32_t soundscaper_ring_push_planar(soundscaper_sample_ring *ring,
	const float *const *source, uint32_t frames)
{
	const uint32_t channels = ring->frame_samples;
	uint32_t write = atomic_load_explicit(&ring->write, memory_order_relaxed);
	const uint32_t space = space_at(ring, write) / channels;
	const uint32_t moved = frames < space ? frames : space;
	if (channels == 1u && moved != 0u) {
		write_interleaved_bytes(ring, write, 0u, (const uint8_t *)source[0], moved * sizeof(float));
		write += moved;
	} else if (channels == 2u && moved != 0u && (write & 1u) == 0u) {
		const uint32_t offset = write & ring->mask;
		const uint32_t first = first_stereo_span(ring, offset, moved);
		interleave_stereo(ring->samples + offset, source[0], source[1], first);
		if (first < moved) {
			interleave_stereo(ring->samples, source[0] + first, source[1] + first, moved - first);
		}
		write += 2u * moved;
	} else if (channels == 6u && moved != 0u) {
		push_surround(ring, write, source, moved, 6u);
		write += 6u * moved;
	} else if (channels == 8u && moved != 0u) {
		push_surround(ring, write, source, moved, 8u);
		write += 8u * moved;
	} else {
		for (uint32_t frame = 0u; frame < moved; ++frame) {
			for (uint32_t channel = 0u; channel < channels; ++channel) {
				ring->samples[write++ & ring->mask] = source[channel][frame];
			}
		}
	}
	atomic_store_explicit(&ring->write, write, memory_order_release);
	return moved;
}

static void read_ring_samples(const soundscaper_sample_ring *ring, uint32_t read,
	float *destination, uint32_t count)
{
	const uint32_t offset = read & ring->mask;
	const uint32_t contiguous = ring->capacity - offset;
	const uint32_t first = count < contiguous ? count : contiguous;
	memcpy(destination, ring->samples + offset, (size_t)first * sizeof(float));
	if (count > first) memcpy(destination + first, ring->samples, (size_t)(count - first) * sizeof(float));
}

static inline void deinterleave_surround(const float *samples, float *const *destination,
	uint32_t first, uint32_t end, uint32_t channels)
{
	for (uint32_t frame = first; frame < end; ++frame) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			destination[channel][frame] = samples[channel];
		}
		samples += channels;
	}
}

static inline void pop_surround(const soundscaper_sample_ring *ring, uint32_t read,
	float *const *destination, uint32_t frames, uint32_t channels)
{
	const uint32_t offset = read & ring->mask;
	const uint32_t contiguous = ring->capacity - offset;
	uint32_t first = contiguous / channels;
	if (first > frames) first = frames;
	deinterleave_surround(ring->samples + offset, destination, 0u, first, channels);
	if (first == frames) return;
	uint32_t next = read + first * channels;
	// Only the frame split by the ring boundary needs per-sample wrapping.
	if ((next & ring->mask) != 0u) {
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			destination[channel][first] = ring->samples[next++ & ring->mask];
		}
		++first;
	}
	deinterleave_surround(ring->samples + (next & ring->mask), destination, first, frames, channels);
}

uint32_t soundscaper_ring_pop_planar(soundscaper_sample_ring *ring,
	float *const *destination, uint32_t frames)
{
	const uint32_t channels = ring->frame_samples;
	const uint32_t write = atomic_load_explicit(&ring->write, memory_order_acquire);
	uint32_t read = atomic_load_explicit(&ring->read, memory_order_relaxed);
	if (frames > (write - read) / channels) return 0u;
	if (channels == 1u && frames != 0u) {
		read_ring_samples(ring, read, destination[0], frames);
		read += frames;
	} else if (channels == 2u && frames != 0u && (read & 1u) == 0u) {
		const uint32_t offset = read & ring->mask;
		const uint32_t first = first_stereo_span(ring, offset, frames);
		deinterleave_stereo(ring->samples + offset, destination[0], destination[1], first);
		if (first < frames) {
			deinterleave_stereo(ring->samples, destination[0] + first, destination[1] + first, frames - first);
		}
		read += 2u * frames;
	} else if (channels == 6u && frames != 0u) {
		pop_surround(ring, read, destination, frames, 6u);
		read += 6u * frames;
	} else if (channels == 8u && frames != 0u) {
		pop_surround(ring, read, destination, frames, 8u);
		read += 8u * frames;
	} else {
		for (uint32_t frame = 0u; frame < frames; ++frame) {
			for (uint32_t channel = 0u; channel < channels; ++channel) {
				destination[channel][frame] = ring->samples[read++ & ring->mask];
			}
		}
	}
	atomic_store_explicit(&ring->read, read, memory_order_release);
	return frames;
}

uint32_t soundscaper_ring_pop(soundscaper_sample_ring *ring, float *destination, uint32_t count)
{
	const uint32_t write = atomic_load_explicit(&ring->write, memory_order_acquire);
	const uint32_t read = atomic_load_explicit(&ring->read, memory_order_relaxed);
	const uint32_t available = write - read;
	uint32_t moved = count < available ? count : available;
	moved -= moved % ring->frame_samples;
	if (moved == 0u) return 0u;
	read_ring_samples(ring, read, destination, moved);
	atomic_store_explicit(&ring->read, read + moved, memory_order_release);
	return moved;
}

uint32_t soundscaper_graph_buffer_frames(
	uint32_t maxsize,
	uint32_t offset,
	uint32_t size,
	uint32_t stride,
	uint32_t *out_byte_offset)
{
	if (out_byte_offset != NULL) *out_byte_offset = 0u;
	if (stride == 0u || offset >= maxsize) return 0u;
	const uint32_t remaining = maxsize - offset;
	const uint32_t readable = size < remaining ? size : remaining;
	if (out_byte_offset != NULL) *out_byte_offset = offset;
	return readable / stride;
}
