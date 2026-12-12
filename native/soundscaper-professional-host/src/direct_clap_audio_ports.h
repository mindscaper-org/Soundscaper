/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_DIRECT_CLAP_AUDIO_PORTS_H
#define SOUNDSCAPER_DIRECT_CLAP_AUDIO_PORTS_H

#include <clap/ext/audio-ports.h>

namespace soundscaper {

struct ClapAudioTopology {
	uint32_t inputChannels = 0u;
	uint32_t outputChannels = 0u;
};

inline bool clapPortChannels(const clap_plugin_t *plugin, const clap_plugin_audio_ports_t *audioPorts,
	bool input, uint32_t &channels)
{
	const uint32_t count = audioPorts->count(plugin, input);
	// Processing supplies at most one audio port per direction. A lone port
	// is unambiguous even if the vendor omitted the MAIN flag.
	if (count > 1u) return false;
	if (count == 0u) {
		channels = 0u;
		return true;
	}
	clap_audio_port_info_t info{};
	if (!audioPorts->get(plugin, 0u, input, &info) || info.channel_count == 0u || info.channel_count > 64u) return false;
	channels = info.channel_count;
	return true;
}

inline bool readClapAudioTopology(const clap_plugin_t *plugin, ClapAudioTopology &topology)
{
	const auto *audioPorts = static_cast<const clap_plugin_audio_ports_t *>(
		plugin->get_extension(plugin, CLAP_EXT_AUDIO_PORTS));
	return audioPorts != nullptr && audioPorts->count != nullptr && audioPorts->get != nullptr
		&& clapPortChannels(plugin, audioPorts, true, topology.inputChannels)
		&& clapPortChannels(plugin, audioPorts, false, topology.outputChannels)
		&& topology.outputChannels > 0u;
}

} // namespace soundscaper

#endif
