/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_PROFESSIONAL_PEER_STATE_H
#define SOUNDSCAPER_PROFESSIONAL_PEER_STATE_H

#include "professional_host_api.h"
#include "professional_peer_codec.h"

#include <memory>
#include <new>

namespace soundscaper::professional {

constexpr std::size_t maximumPeerPluginStateBytes = codec::maximumFrameBytes - 64u;

inline soundscaper_pro_status writePeerCapturedState(soundscaper_pro_plugin_instance *plugin,
	codec::Writer &writer, decltype(&soundscaper_pro_plugin_save_state) capture)
{
	if (plugin == nullptr) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	// The size probe also serializes live vendor state. Capture it only once,
	// leaving the unused portion of the bounded buffer uninitialized.
	const std::unique_ptr<uint8_t[]> bytes(new (std::nothrow) uint8_t[maximumPeerPluginStateBytes]);
	if (!bytes) return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
	std::size_t written = 0u;
	const auto status = capture(plugin, bytes.get(), maximumPeerPluginStateBytes, &written);
	if (status != SOUNDSCAPER_PRO_OK) return status;
	if (written > maximumPeerPluginStateBytes || !writer.blob(bytes.get(), written)) {
		return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
	}
	return SOUNDSCAPER_PRO_OK;
}

inline soundscaper_pro_status writePeerPluginState(
	soundscaper_pro_plugin_instance *plugin, codec::Writer &writer)
{
	return writePeerCapturedState(plugin, writer, soundscaper_pro_plugin_save_state);
}

} // namespace soundscaper::professional

#endif
