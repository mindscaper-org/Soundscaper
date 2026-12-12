/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_LADSPA_PLUGIN_METADATA_H
#define SOUNDSCAPER_LADSPA_PLUGIN_METADATA_H

#include "professional_host_api.h"

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace soundscaper {

struct LadspaParameterHint {
	uint32_t port = 0u;
	uint32_t flags = 0u;
};

struct LadspaAudioTopology {
	uint32_t inputs = 0u;
	uint32_t outputs = 0u;
};

// Keep the exact library open while one scan or instance selection reads its descriptors.
class LadspaDescriptorReader {
public:
	soundscaper_pro_status read(const char *path, uint32_t descriptorIndex, int32_t &nativeId,
		LadspaAudioTopology *topology = nullptr);

private:
	using Library = std::unique_ptr<void, int (*)(void *)>;
	Library library{nullptr, nullptr};
	std::string openedPath;
	void *descriptorFunction = nullptr;
};

soundscaper_pro_status inspectLadspaParameters(
	const std::string &path, uint32_t descriptorIndex, std::vector<LadspaParameterHint> &hints);

} // namespace soundscaper

#endif
