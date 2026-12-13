/* SPDX-License-Identifier: AGPL-3.0-only */

#include "os_mp3_profile.h"

#include <array>
#include <cstddef>

namespace soundscaper::os_audio {
namespace {

constexpr std::array<uint32_t, 16u> mpeg1Layer3BitratesKbps{
	0u, 32u, 40u, 48u, 56u, 64u, 80u, 96u,
	112u, 128u, 160u, 192u, 224u, 256u, 320u, 0u,
};
constexpr std::array<uint32_t, 3u> mpeg1SampleRates{ 44100u, 48000u, 32000u };

uint32_t bigEndian32(const uint8_t *bytes)
{
	return static_cast<uint32_t>(bytes[0]) << 24u
		| static_cast<uint32_t>(bytes[1]) << 16u
		| static_cast<uint32_t>(bytes[2]) << 8u
		| static_cast<uint32_t>(bytes[3]);
}

bool id3v2Offset(const std::vector<uint8_t> &bytes, size_t &offset)
{
	offset = 0u;
	if (bytes.size() < 3u || bytes[0] != 'I' || bytes[1] != 'D' || bytes[2] != '3') return true;
	if (bytes.size() < 10u || bytes[3] < 2u || bytes[3] > 4u || bytes[4] == 0xffu
		|| bytes[6] >= 0x80u || bytes[7] >= 0x80u || bytes[8] >= 0x80u || bytes[9] >= 0x80u) {
		return false;
	}
	const size_t payload = static_cast<size_t>(bytes[6]) << 21u
		| static_cast<size_t>(bytes[7]) << 14u
		| static_cast<size_t>(bytes[8]) << 7u
		| static_cast<size_t>(bytes[9]);
	const size_t footer = (bytes[5] & 0x10u) == 0u ? 0u : 10u;
	if (payload > bytes.size() - 10u || footer > bytes.size() - 10u - payload) return false;
	offset = 10u + payload + footer;
	return true;
}

} // namespace

bool exactMp3(
	const std::vector<uint8_t> &bytes,
	uint32_t expectedSampleRate,
	uint32_t expectedChannelCount,
	uint32_t expectedBitrateKbps)
{
	if (bytes.empty() || expectedSampleRate == 0u
		|| expectedChannelCount < 1u || expectedChannelCount > 2u
		|| expectedBitrateKbps == 0u) return false;
	size_t offset = 0u;
	if (!id3v2Offset(bytes, offset) || bytes.size() - offset < 4u) return false;
	// Verify the first header's MPEG version, layer and requested CBR tuple.
	constexpr uint32_t mpegMask = 0xfffe0000u;
	constexpr uint32_t mpeg1Layer3 = 0xffe00000u | (3u << 19u) | (1u << 17u);
	const uint32_t first = bigEndian32(bytes.data() + offset);
	const uint32_t bitrateIndex = first >> 12u & 0x0fu;
	const uint32_t rateIndex = first >> 10u & 0x03u;
	if ((first & mpegMask) != mpeg1Layer3 || rateIndex >= mpeg1SampleRates.size()
		|| mpeg1Layer3BitratesKbps[bitrateIndex] != expectedBitrateKbps
		|| mpeg1SampleRates[rateIndex] != expectedSampleRate) return false;
	// Later headers must match the verified geometry. Padding remains per frame.
	constexpr uint32_t profileMask = mpegMask | (0xfu << 12u) | (3u << 10u);
	const uint32_t profile = first & profileMask;
	const bool mono = expectedChannelCount == 1u;
	const uint64_t unpaddedFrameBytes = 144000ull * expectedBitrateKbps / expectedSampleRate;
	uint32_t frameCount = 0u;
	while (offset <= bytes.size() && bytes.size() - offset >= 4u) {
		const uint32_t header = bigEndian32(bytes.data() + offset);
		if ((header & profileMask) != profile) break;
		if (((header & 0xc0u) == 0xc0u) != mono) return false;
		const uint32_t padding = header >> 9u & 0x01u;
		const uint64_t frameBytes = unpaddedFrameBytes + padding;
		if (frameBytes < 4u || frameBytes > bytes.size() - offset) return false;
		offset += static_cast<size_t>(frameBytes);
		frameCount += 1u;
	}
	const bool id3v1 = bytes.size() - offset == 128u
		&& bytes[offset] == 'T' && bytes[offset + 1u] == 'A' && bytes[offset + 2u] == 'G';
	return frameCount >= 2u && (offset == bytes.size() || id3v1);
}

} // namespace soundscaper::os_audio
