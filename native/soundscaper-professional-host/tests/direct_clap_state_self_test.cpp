/* SPDX-License-Identifier: AGPL-3.0-only */

#include "direct_clap_adapter.h"

#include <array>
#include <cstdio>
#include <cstring>

namespace {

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

} // namespace

int main(int argc, char **argv)
{
	if (argc == 3 && checkState(argv[1], false) && checkState(argv[2], true)) return 0;
	std::fputs("Direct CLAP save changed state bytes or result status.\n", stderr);
	return 1;
}
