/* SPDX-License-Identifier: AGPL-3.0-only */
#include "ara_clip_data.h"
#include <array>
#include <bit>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <limits>
#define REQUIRE(condition) do { if (!(condition)) { std::fprintf(stderr, "ARA PCM check failed at %d\n", __LINE__); return 1; } } while (false)

namespace {

int validatesWholePacketsBeforeAppending()
{
	constexpr uint32_t frames = 33u;
	soundscaper::AraClipData data;
	const soundscaper_pro_ara_clip clip{"packet-source", "Packet validation", 48000.0, 2u, frames,
		0.0, 0.0, frames / 48000.0};
	REQUIRE(data.configure(clip) == SOUNDSCAPER_PRO_OK);
	std::array<float, frames> left{}, right{};
	left.fill(0.25F);
	right.fill(-0.5F);
	left[0] = -0.0F;
	right[16] = std::numeric_limits<float>::denorm_min();
	const float *input[]{left.data(), right.data()};
	for (uint32_t index : {0u, 15u, 16u, 31u, 32u}) {
		const float saved = right[index];
		for (uint32_t invalid : {0x7f800000u, 0xff800000u, 0x7fc00000u, 0x7f800001u}) {
			right[index] = std::bit_cast<float>(invalid);
			REQUIRE(data.write(0u, input, 2u, frames) == SOUNDSCAPER_PRO_FORMAT_REFUSED);
			REQUIRE(!data.ready());
		}
		right[index] = saved;
	}
	REQUIRE(data.write(0u, input, 2u, frames) == SOUNDSCAPER_PRO_OK);
	std::array<float, frames> readLeft{}, readRight{};
	void *output[]{readLeft.data(), readRight.data()};
	REQUIRE(data.ready() && data.read(0, frames, output, false));
	REQUIRE(std::memcmp(readLeft.data(), left.data(), frames * sizeof(float)) == 0);
	REQUIRE(std::memcmp(readRight.data(), right.data(), frames * sizeof(float)) == 0);
	return 0;
}

} // namespace

int main()
{
	soundscaper::AraClipData data;
	soundscaper_pro_ara_clip clip{"stable-source", "Selected clip", 48000.0, 2u, 4u, 0.0, 12.0, 4.0 / 48000.0};
	REQUIRE(data.configure(clip) == SOUNDSCAPER_PRO_OK);
	REQUIRE(!data.ready());
	const std::array<float, 4> left{-0.0F, 0.2F, 0.3F, 0.4F}, right{-0.1F, -0.2F, -0.3F, -0.0F};
	const float *input[]{left.data(), right.data()};
	std::array<float, 6> first{}, second{};
	void *output[]{first.data(), second.data()};
	REQUIRE(data.write(1u, input, 2u, 4u) == SOUNDSCAPER_PRO_FORMAT_REFUSED);
	REQUIRE(data.write(0u, input, 2u, 2u) == SOUNDSCAPER_PRO_OK);
	const std::array<float, 2> invalidRight{1.0F, std::numeric_limits<float>::quiet_NaN()};
	const float *invalid[]{left.data(), invalidRight.data()};
	REQUIRE(data.write(2u, invalid, 2u, 2u) == SOUNDSCAPER_PRO_FORMAT_REFUSED);
	REQUIRE(!data.ready() && !data.read(0, 4, output, false));
	const float *remaining[]{left.data() + 2u, right.data() + 2u};
	REQUIRE(data.write(2u, remaining, 2u, 2u) == SOUNDSCAPER_PRO_OK);
	REQUIRE(data.ready());
	REQUIRE(data.read(-1, 6, output, false));
	REQUIRE(std::memcmp(first.data() + 1u, left.data(), left.size() * sizeof(float)) == 0);
	REQUIRE(std::memcmp(second.data() + 1u, right.data(), right.size() * sizeof(float)) == 0);
	REQUIRE(first[0] == 0.0F && first[5] == 0.0F);
	REQUIRE(!std::signbit(first[0]) && !std::signbit(first[5]));
	std::array<double, 2> wideLeft{}, wideRight{};
	void *wide[]{wideLeft.data(), wideRight.data()};
	REQUIRE(data.read(2, 2, wide, true));
	REQUIRE(wideLeft[0] == static_cast<double>(left[2]) && wideRight[1] == static_cast<double>(right[3]));
	REQUIRE(std::signbit(wideRight[1]));
	REQUIRE(data.read(-1, 2, wide, true));
	REQUIRE(wideLeft[0] == 0.0 && !std::signbit(wideLeft[0]) && std::signbit(wideLeft[1]));
	REQUIRE(data.read(3, 2, wide, true));
	REQUIRE(std::signbit(wideRight[0]) && wideRight[1] == 0.0 && !std::signbit(wideRight[1]));
	for (const auto start : { std::numeric_limits<int64_t>::min(), std::numeric_limits<int64_t>::max() - 6, int64_t{4} }) {
		first.fill(1.0F); second.fill(1.0F);
		REQUIRE(data.read(start, 6, output, false));
		REQUIRE((first == std::array<float, 6>{} && second == std::array<float, 6>{}));
	}
	first.fill(1.0F);
	REQUIRE(data.read(std::numeric_limits<int64_t>::min(), 0, output, false));
	REQUIRE(first[0] == 1.0F);
	REQUIRE(!data.read(std::numeric_limits<int64_t>::max(), 2, output, false));
	REQUIRE(!data.read(0, -1, output, false));
	clip.frame_count = std::numeric_limits<uint32_t>::max();
	REQUIRE(data.configure(clip) == SOUNDSCAPER_PRO_STATE_TOO_LARGE);
	clip.frame_count = 4u;
	clip.duration_seconds = 1.0;
	REQUIRE(data.configure(clip) == SOUNDSCAPER_PRO_FORMAT_REFUSED);
	clip.duration_seconds = 4.0 / 48000.0;
	clip.source_start_seconds = std::numeric_limits<double>::quiet_NaN();
	REQUIRE(data.configure(clip) == SOUNDSCAPER_PRO_FORMAT_REFUSED);
	clip.source_start_seconds = 0.0;
	clip.frame_count = 2u;
	clip.channel_count = 1u;
	clip.duration_seconds = 2.0 / 48000.0;
	REQUIRE(data.configure(clip) == SOUNDSCAPER_PRO_OK);
	REQUIRE(!data.ready());
	REQUIRE(data.write(0u, remaining, 1u, 2u) == SOUNDSCAPER_PRO_OK);
	REQUIRE(data.ready() && data.read(0, 2, output, false));
	REQUIRE(first[0] == left[2] && first[1] == left[3]);
	return validatesWholePacketsBeforeAppending();
}
