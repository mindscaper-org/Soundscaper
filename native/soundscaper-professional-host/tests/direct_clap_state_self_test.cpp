/* SPDX-License-Identifier: AGPL-3.0-only */

#include "direct_clap_adapter.h"

#include <array>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <limits>
#include <string_view>
#include <thread>
#include <vector>

namespace {

bool checkLatency(const char *path)
{
	std::unique_ptr<soundscaper::DirectClapInstance> plugin;
	if (soundscaper::openDirectClap(path, "org.soundscaper.fixture.deterministic-gain",
		48000.0, 256u, plugin) != SOUNDSCAPER_PRO_OK || plugin == nullptr || plugin->latency() != 32u) return false;
	bool rendered = false;
	uint32_t latency = 0u;
	std::thread processing([&]() {
		const std::array<float, 2> left{-0.0F, 0.125F}, right{-0.25F, 0.5F};
		std::array<float, 2> outLeft{}, outRight{};
		const float *inputs[]{left.data(), right.data()};
		float *outputs[]{outLeft.data(), outRight.data()};
		rendered = plugin->process(inputs, 2u, outputs, 2u, 2u) == SOUNDSCAPER_PRO_OK
			&& std::signbit(outLeft[0]) && outLeft[1] == 0.25F
			&& outRight[0] == -0.5F && outRight[1] == 1.0F;
		latency = plugin->latency();
	});
	processing.join();
	if (rendered && latency == 32u) return true;
	std::fprintf(stderr, "Direct CLAP worker render succeeded=%d, latency=%u (expected 32).\n",
		static_cast<int>(rendered), static_cast<unsigned int>(latency));
	return false;
}

bool checkState(const char *path, bool empty)
{
	std::unique_ptr<soundscaper::DirectClapInstance> plugin;
	if (soundscaper::openDirectClap(path, "org.soundscaper.fixture.deterministic-gain",
		48000.0, 256u, plugin) != SOUNDSCAPER_PRO_OK || plugin == nullptr) return false;
	std::array<uint8_t, sizeof(float)> bytes;
	bytes.fill(0x5au);
	const auto untouched = bytes;
	size_t written = bytes.size();
	if (plugin->saveState(bytes.data(), bytes.size(), written) != SOUNDSCAPER_PRO_OK) return false;
	if (empty) {
		if (written != 0u || bytes != untouched) return false;
		written = bytes.size();
		return plugin->saveState(nullptr, 0u, written) == SOUNDSCAPER_PRO_OK && written == 0u;
	}
	const float gain = 2.0F;
	if (written != sizeof(gain) || std::memcmp(bytes.data(), &gain, sizeof(gain)) != 0) return false;
	bytes = untouched;
	return plugin->saveState(bytes.data(), sizeof(gain) - 1u, written) == SOUNDSCAPER_PRO_STATE_TOO_LARGE
		&& written == sizeof(gain) && bytes == untouched
		&& plugin->saveState(nullptr, sizeof(gain), written) == SOUNDSCAPER_PRO_STATE_REJECTED
		&& written == sizeof(gain);
}

bool checkSaveRefusals(const char *path)
{
	std::unique_ptr<soundscaper::DirectClapInstance> plugin;
	if (soundscaper::openDirectClap(path, "org.soundscaper.fixture.deterministic-gain",
		48000.0, 256u, plugin) != SOUNDSCAPER_PRO_OK || plugin == nullptr) return false;
	const struct {
		float gain;
		soundscaper_pro_status expected;
	} cases[] {
		{3.0F, SOUNDSCAPER_PRO_STATE_REJECTED}, // Refusal after a valid prefix.
		{3.5F, SOUNDSCAPER_PRO_STATE_REJECTED}, // Refusal before writing anything.
		{4.0F, SOUNDSCAPER_PRO_STATE_TOO_LARGE},
	};
	for (const auto &[gain, expected] : cases) {
		std::array<uint8_t, sizeof(gain)> state;
		std::memcpy(state.data(), &gain, sizeof(gain));
		if (plugin->loadState(state.data(), state.size()) != SOUNDSCAPER_PRO_OK) return false;
		std::array<uint8_t, sizeof(gain)> bytes;
		bytes.fill(0x5au);
		const auto untouched = bytes;
		const size_t sentinel = bytes.size() + 1u;
		size_t written = sentinel;
		const auto status = plugin->saveState(bytes.data(), bytes.size(), written);
		if (status != expected || written != sentinel || bytes != untouched) {
			std::fprintf(stderr, "CLAP state refusal %.1f returned %u, expected %u.\n",
				gain, static_cast<unsigned int>(status), static_cast<unsigned int>(expected));
			return false;
		}
	}
	return true;
}

bool checkParameters(const char *path)
{
	std::unique_ptr<soundscaper::DirectClapInstance> plugin;
	if (soundscaper::openDirectClap(path, "org.soundscaper.fixture.deterministic-gain",
		48000.0, 256u, plugin) != SOUNDSCAPER_PRO_OK || plugin == nullptr) return false;
	std::vector<soundscaper_pro_plugin_parameter> parameters;
	soundscaper_pro_plugin_capability_report capabilities{};
	if (plugin->capabilities(capabilities) != SOUNDSCAPER_PRO_OK || capabilities.parameter_count != 5u
		|| plugin->describeParameters(parameters) != SOUNDSCAPER_PRO_OK || parameters.size() != 5u
		|| std::string_view(parameters[0].name) != "Bipolar modulation"
		|| std::string_view(parameters[2].id) != "2" || std::string_view(parameters[2].name) != "2") {
		std::fputs("Direct CLAP inventory changed visible controls or exposed a hidden control.\n", stderr);
		return false;
	}
	double reported = -1.0;
	const auto write = [&](uint32_t index, double value) {
		return plugin->writeParameter(index, value) == SOUNDSCAPER_PRO_OK
			&& plugin->readParameter(index, reported) == SOUNDSCAPER_PRO_OK;
	};
	const auto renders = [&](float gain) {
		const std::array<float, 4> left{-0.0F, 1.0F, 0.5F, -1.0F};
		const std::array<float, 4> right{1.0F, -1.0F, 0.5F, -0.0F};
		std::array<float, 4> outputLeft{}, outputRight{}, expectedLeft{}, expectedRight{};
		for (size_t frame = 0u; frame < left.size(); ++frame) {
			expectedLeft[frame] = left[frame] * gain;
			expectedRight[frame] = right[frame] * gain;
		}
		const float *inputs[]{left.data(), right.data()};
		float *outputs[]{outputLeft.data(), outputRight.data()};
		return plugin->process(inputs, 2u, outputs, 2u, static_cast<uint32_t>(left.size())) == SOUNDSCAPER_PRO_OK
			&& std::memcmp(outputLeft.data(), expectedLeft.data(), expectedLeft.size() * sizeof(float)) == 0
			&& std::memcmp(outputRight.data(), expectedRight.data(), expectedRight.size() * sizeof(float)) == 0;
	};
	if (!write(0u, 0.0) || reported != 0.0 || !renders(1.5F)
		|| !write(0u, 0.75) || std::abs(reported - 0.75) > 1e-14 || !renders(2.1F)
		|| !write(0u, 1.0) || reported != 1.0 || !renders(2.3F)) {
		std::fprintf(stderr, "Bipolar continuous control stopped at normalized %.17g.\n", reported);
		return false;
	}
	return write(1u, 0.0) && reported == 0.0 && write(1u, 0.45) && reported == 0.5
		&& write(1u, 1.0) && reported == 1.0 && write(2u, 0.75) && reported == 0.75
		&& write(2u, 1.0) && reported == 1.0 && write(3u, 0.0) && reported == 0.0 && renders(-0.0F)
		&& write(4u, 1.0) && reported == 1.0 && renders(0x1p-60F)
		&& plugin->writeParameter(4u, -0.01) == SOUNDSCAPER_PRO_FORMAT_REFUSED
		&& plugin->writeParameter(4u, 1.01) == SOUNDSCAPER_PRO_FORMAT_REFUSED
		&& plugin->writeParameter(4u, std::numeric_limits<double>::quiet_NaN()) == SOUNDSCAPER_PRO_FORMAT_REFUSED
		&& plugin->writeParameter(5u, 1.0) == SOUNDSCAPER_PRO_FORMAT_REFUSED
		&& plugin->readParameter(5u, reported) == SOUNDSCAPER_PRO_FORMAT_REFUSED
		&& reported == 1.0 && renders(0x1p-60F);
}

} // namespace

int main(int argc, char **argv)
{
	if (argc != 3 || !checkState(argv[1], false) || !checkState(argv[2], true)) {
		std::fputs("Direct CLAP save changed state bytes or result status.\n", stderr);
		return 1;
	}
	if (!checkParameters(argv[1])) {
		std::fputs("Direct CLAP parameter round trip changed its value or PCM.\n", stderr);
		return 2;
	}
	if (!checkSaveRefusals(argv[2])) return 3;
	if (!checkLatency(argv[1])) return 4;
	return 0;
}
