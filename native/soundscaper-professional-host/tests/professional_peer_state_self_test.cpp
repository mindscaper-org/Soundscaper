/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_peer_state.h"

#include <algorithm>
#include <cstdio>
#include <vector>

using soundscaper::professional::codec::Reader;
using soundscaper::professional::codec::Writer;
using soundscaper::professional::maximumPeerPluginStateBytes;
using soundscaper::professional::writePeerPluginState;

struct soundscaper_pro_plugin_instance {
	std::size_t captures = 0u;
	std::size_t initialBytes = 0u;
	soundscaper_pro_status fault = SOUNDSCAPER_PRO_OK;
};

soundscaper_pro_status soundscaper_pro_plugin_save_state(soundscaper_pro_plugin_instance *instance,
	uint8_t *bytes, std::size_t capacity, std::size_t *written)
{
	*written = instance->initialBytes + instance->captures++;
	if (instance->fault != SOUNDSCAPER_PRO_OK) return instance->fault;
	if (*written > capacity) return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
	if (*written > 0u) std::fill_n(bytes, *written, 0x4bu);
	return SOUNDSCAPER_PRO_OK;
}

bool readCapture(soundscaper_pro_plugin_instance &plugin, const std::vector<uint8_t> &expected)
{
	Writer writer;
	if (writePeerPluginState(&plugin, writer) != SOUNDSCAPER_PRO_OK || plugin.captures != 1u) return false;
	Reader reader(writer.bytes());
	std::vector<uint8_t> actual;
	return reader.blob(actual, maximumPeerPluginStateBytes) && actual == expected && reader.done();
}

bool expectRefusal(soundscaper_pro_plugin_instance &plugin, soundscaper_pro_status status)
{
	Writer writer;
	return writePeerPluginState(&plugin, writer) == status && plugin.captures == 1u && writer.bytes().empty();
}

int main()
{
	soundscaper_pro_plugin_instance growing{ 0u, 1u };
	soundscaper_pro_plugin_instance empty;
	soundscaper_pro_plugin_instance oversized{ 0u, maximumPeerPluginStateBytes + 1u };
	soundscaper_pro_plugin_instance unsupported{ 0u, 0u, SOUNDSCAPER_PRO_UNSUPPORTED };
	soundscaper_pro_plugin_instance rejected{ 0u, 0u, SOUNDSCAPER_PRO_STATE_REJECTED };
	if (readCapture(growing, { 0x4bu }) && readCapture(empty, {})
		&& expectRefusal(oversized, SOUNDSCAPER_PRO_STATE_TOO_LARGE)
		&& expectRefusal(unsupported, SOUNDSCAPER_PRO_UNSUPPORTED)
		&& expectRefusal(rejected, SOUNDSCAPER_PRO_STATE_REJECTED)) return 0;
	std::fputs("Professional peer state capture or refusal check failed.\n", stderr);
	return 1;
}
