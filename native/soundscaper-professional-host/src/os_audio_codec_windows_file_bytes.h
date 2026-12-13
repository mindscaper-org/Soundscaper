/* SPDX-License-Identifier: AGPL-3.0-only */

/**
 * Bounded input reads for the reviewed Windows codecs, and the byte-level
 * admission they feed.
 *
 * Every path the codecs touch is a private scratch path the caller owns, and
 * both the admitted input and the completed output are proven from their bytes.
 * The reads are wide-path so a profile decision never depends on the process
 * ANSI code page, and they refuse directories, reparse points, and anything
 * longer than the caller's bound rather than reading part of a file.
 */

#ifndef SOUNDSCAPER_PRO_OS_AUDIO_CODEC_WINDOWS_FILE_BYTES_H
#define SOUNDSCAPER_PRO_OS_AUDIO_CODEC_WINDOWS_FILE_BYTES_H

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include "os_aac_m4a_profile.h"
#include "os_audio_codec_contract.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cstdint>
#include <limits>
#include <memory>
#include <new>
#include <span>
#include <string>
#include <utility>

namespace soundscaper::os_audio {

static_assert(std::endian::native == std::endian::little
	&& sizeof(float) == 4u && std::numeric_limits<float>::is_iec559);

inline bool readAllBytes(HANDLE input, BYTE *bytes, size_t length)
{
	size_t offset = 0u;
	while (offset < length) {
		const DWORD requested = static_cast<DWORD>(std::min<size_t>(
			length - offset, std::numeric_limits<DWORD>::max()));
		DWORD readBytes = 0u;
		if (!ReadFile(input, bytes + offset, requested, &readBytes, nullptr) || readBytes == 0u) {
			return false;
		}
		offset += readBytes;
	}
	return true;
}

inline bool regularFileSize(HANDLE file, uint64_t &size)
{
	BY_HANDLE_FILE_INFORMATION metadata{};
	if (!GetFileInformationByHandle(file, &metadata) || (metadata.dwFileAttributes
		& (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0u) return false;
	size = (static_cast<uint64_t>(metadata.nFileSizeHigh) << 32u) | metadata.nFileSizeLow;
	return true;
}

enum class BoundedFileRead {
	read,
	unreadable,
	overLimit,
};

struct EncodedFileBytes {
	std::unique_ptr<uint8_t[]> storage;
	size_t length = 0u;

	std::span<const uint8_t> view() const { return {storage.get(), length}; }
};

/** Reads the whole regular file at path when it is at most maximumBytes long. */
inline BoundedFileRead boundedFileBytes(
	const std::wstring &path,
	uint64_t maximumBytes,
	EncodedFileBytes &bytes)
{
	HANDLE input = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
		FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
	if (input == INVALID_HANDLE_VALUE) return BoundedFileRead::unreadable;
	uint64_t size = 0u;
	if (!regularFileSize(input, size) || size == 0u) {
		CloseHandle(input);
		return BoundedFileRead::unreadable;
	}
	if (size > maximumBytes || size > std::numeric_limits<DWORD>::max()) {
		CloseHandle(input);
		return size > maximumBytes ? BoundedFileRead::overLimit : BoundedFileRead::unreadable;
	}
	const auto length = static_cast<size_t>(size);
	// Win32 fills these bytes before the buffer is published to the profile parser.
	std::unique_ptr<uint8_t[]> storage(new (std::nothrow) uint8_t[length]);
	const bool read = storage && readAllBytes(input, storage.get(), length);
	const bool closed = CloseHandle(input) != 0;
	if (!read || !closed) return BoundedFileRead::unreadable;
	bytes = {std::move(storage), length};
	return BoundedFileRead::read;
}

/** Read exact interleaved stereo Float32 and apply the reviewed PCM16 rounding. */
inline bool readFloat32StereoPcm16(
	const std::wstring &path,
	uint64_t expectedBytes,
	std::unique_ptr<int16_t[]> &pcm,
	uint64_t &frameCount)
{
	if (expectedBytes == 0u || expectedBytes > 32u * 1024u * 1024u
		|| expectedBytes % (2u * sizeof(float)) != 0u
		|| expectedBytes > std::numeric_limits<DWORD>::max()) return false;
	HANDLE input = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
		FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
	if (input == INVALID_HANDLE_VALUE) return false;
	uint64_t size = 0u;
	if (!regularFileSize(input, size) || size != expectedBytes) {
		CloseHandle(input);
		return false;
	}
	const auto sampleCount = static_cast<size_t>(expectedBytes) / sizeof(float);
	// Conversion initializes every admitted sample. Keep it private until the full read succeeds.
	std::unique_ptr<int16_t[]> converted(new (std::nothrow) int16_t[sampleCount]);
	if (!converted) {
		CloseHandle(input);
		return false;
	}
	std::array<float, 8192u> block;
	bool valid = true;
	for (size_t offset = 0u; offset < sampleCount && valid;) {
		const size_t count = std::min(sampleCount - offset, block.size());
		if (!readAllBytes(input, reinterpret_cast<BYTE *>(block.data()), count * sizeof(float))) {
			valid = false;
			break;
		}
		for (size_t index = 0u; index < count; ++index) {
			if (!quantizeFloat32Pcm16(block[index], converted[offset + index])) {
				valid = false;
				break;
			}
		}
		offset += count;
	}
	const bool closed = CloseHandle(input) != 0;
	if (!valid || !closed) return false;
	frameCount = sampleCount / 2u;
	pcm = std::move(converted);
	return true;
}

enum class EncodedOutputInspection {
	exact,
	invalid,
	/* The completed file was read whole and is not the exact admitted tuple.
	 * That is a verdict about the encoder's output, not a failure to encode. */
	notExact,
	overLimit,
};

inline EncodedOutputInspection inspectEncodedOutput(
	const std::wstring &path,
	uint64_t maximumBytes,
	uint64_t &outputBytes,
	AacLcM4aRefusal &refusal)
{
	EncodedFileBytes bytes;
	const BoundedFileRead outcome = boundedFileBytes(path, maximumBytes, bytes);
	if (outcome == BoundedFileRead::overLimit) return EncodedOutputInspection::overLimit;
	if (outcome != BoundedFileRead::read) return EncodedOutputInspection::invalid;
	if (!exactAacLcM4a(bytes.view(), 48000u, 2u, refusal)) {
		return EncodedOutputInspection::notExact;
	}
	outputBytes = bytes.length;
	return EncodedOutputInspection::exact;
}

/**
 * Proves the admitted M4A input is exact AAC-LC from its own bytes. The length
 * was already authenticated, so a file that is no longer exactly that long is
 * refused by the bound rather than read in part.
 */
inline bool exactAacLcInput(
	const std::wstring &path,
	uint64_t expectedBytes,
	uint32_t sampleRate,
	uint32_t channelCount,
	AacLcM4aRefusal &refusal)
{
	EncodedFileBytes bytes;
	refusal = AacLcM4aRefusal::bounds;
	if (expectedBytes == 0u || expectedBytes > 32u * 1024u * 1024u
		|| boundedFileBytes(path, expectedBytes, bytes) != BoundedFileRead::read
		|| bytes.length != expectedBytes) return false;
	return exactAacLcM4a(bytes.view(), sampleRate, channelCount, refusal);
}

} // namespace soundscaper::os_audio

#endif
