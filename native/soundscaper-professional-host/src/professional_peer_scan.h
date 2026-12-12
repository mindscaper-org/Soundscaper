/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_PROFESSIONAL_PEER_SCAN_H
#define SOUNDSCAPER_PROFESSIONAL_PEER_SCAN_H

#include "professional_host_api.h"
#include "professional_peer_codec.h"

#include <memory>
#include <string>
#include <vector>

namespace soundscaper::professional {

inline bool writePeerPluginDescription(codec::Writer &writer, const soundscaper_pro_plugin_description &value)
{
	// M5F uses zero audio outputs for a descriptor the host cannot render.
	const uint32_t outputs = value.status == SOUNDSCAPER_PRO_OK ? value.output_channels : 0u;
	return writer.text(value.format) && writer.text(value.stable_id) && writer.text(value.name)
		&& writer.text(value.vendor) && writer.text(value.version)
		&& writer.unsigned32(value.input_channels) && writer.unsigned32(outputs)
		&& writer.unsigned32(value.is_instrument) && writer.unsigned32(value.latency_frames);
}

inline soundscaper_pro_status scanPeerPlugin(const std::string &format, const std::string &path,
	std::vector<soundscaper_pro_plugin_description> &values)
{
	// A count-only call also loads the vendor bundle and enumerates its descriptors.
	auto descriptions = std::make_unique_for_overwrite<soundscaper_pro_plugin_description[]>(
		SOUNDSCAPER_PRO_MAX_PLUGIN_DESCRIPTORS);
	std::size_t written = 0u;
	const auto status = soundscaper_pro_plugin_scan(format.c_str(), path.c_str(), descriptions.get(),
		SOUNDSCAPER_PRO_MAX_PLUGIN_DESCRIPTORS, &written);
	if (status != SOUNDSCAPER_PRO_OK) return status;
	if (written == 0u || written > SOUNDSCAPER_PRO_MAX_PLUGIN_DESCRIPTORS) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	values.assign(descriptions.get(), descriptions.get() + written);
	return SOUNDSCAPER_PRO_OK;
}

} // namespace soundscaper::professional

#endif
