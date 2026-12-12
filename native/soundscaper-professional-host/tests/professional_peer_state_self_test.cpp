/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_ara_peer.h"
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

soundscaper_pro_status soundscaper_pro_plugin_ara_save(soundscaper_pro_plugin_instance *instance,
	uint8_t *bytes, std::size_t capacity, std::size_t *written)
{
	return soundscaper_pro_plugin_save_state(instance, bytes, capacity, written);
}

uint32_t soundscaper_pro_plugin_ara_supported(soundscaper_pro_plugin_instance *) { return 1u; }
uint32_t soundscaper_pro_plugin_latency(soundscaper_pro_plugin_instance *) { return 0u; }
soundscaper_pro_status soundscaper_pro_plugin_ara_configure(soundscaper_pro_plugin_instance *, const soundscaper_pro_ara_clip *)
{
	return SOUNDSCAPER_PRO_UNSUPPORTED;
}
soundscaper_pro_status soundscaper_pro_plugin_ara_write(soundscaper_pro_plugin_instance *, uint32_t, const float *const *,
	uint32_t, uint32_t)
{
	return SOUNDSCAPER_PRO_UNSUPPORTED;
}
soundscaper_pro_status soundscaper_pro_plugin_ara_bind(soundscaper_pro_plugin_instance *)
{
	return SOUNDSCAPER_PRO_UNSUPPORTED;
}
soundscaper_pro_status soundscaper_pro_plugin_ara_render(soundscaper_pro_plugin_instance *, uint32_t, float **,
	uint32_t, uint32_t)
{
	return SOUNDSCAPER_PRO_UNSUPPORTED;
}
soundscaper_pro_status soundscaper_pro_plugin_ara_load(soundscaper_pro_plugin_instance *, const uint8_t *, std::size_t)
{
	return SOUNDSCAPER_PRO_UNSUPPORTED;
}

using Capture = soundscaper_pro_status (*)(soundscaper_pro_plugin_instance *, Writer &);

soundscaper_pro_status captureAra(soundscaper_pro_plugin_instance *plugin, Writer &writer)
{
	const std::vector<uint8_t> emptyRequest;
	Reader reader(emptyRequest);
	return soundscaper::professional::dispatchAraPeer(17u, plugin, reader, writer);
}

bool readCapture(Capture capture, soundscaper_pro_plugin_instance &plugin, const std::vector<uint8_t> &expected)
{
	Writer writer;
	if (capture(&plugin, writer) != SOUNDSCAPER_PRO_OK || plugin.captures != 1u) return false;
	Reader reader(writer.bytes());
	std::vector<uint8_t> actual;
	return reader.blob(actual, maximumPeerPluginStateBytes) && actual == expected && reader.done();
}

bool expectRefusal(Capture capture, soundscaper_pro_plugin_instance &plugin, soundscaper_pro_status status)
{
	Writer writer;
	return capture(&plugin, writer) == status && plugin.captures == 1u && writer.bytes().empty();
}

bool checkCapture(Capture capture)
{
	soundscaper_pro_plugin_instance growing{ 0u, 1u };
	soundscaper_pro_plugin_instance empty;
	soundscaper_pro_plugin_instance oversized{ 0u, maximumPeerPluginStateBytes + 1u };
	soundscaper_pro_plugin_instance unsupported{ 0u, 0u, SOUNDSCAPER_PRO_UNSUPPORTED };
	soundscaper_pro_plugin_instance rejected{ 0u, 0u, SOUNDSCAPER_PRO_STATE_REJECTED };
	return readCapture(capture, growing, { 0x4bu }) && readCapture(capture, empty, {})
		&& expectRefusal(capture, oversized, SOUNDSCAPER_PRO_STATE_TOO_LARGE)
		&& expectRefusal(capture, unsupported, SOUNDSCAPER_PRO_UNSUPPORTED)
		&& expectRefusal(capture, rejected, SOUNDSCAPER_PRO_STATE_REJECTED);
}

int main()
{
	if (checkCapture(writePeerPluginState) && checkCapture(captureAra)) return 0;
	std::fputs("Professional peer state capture or refusal check failed.\n", stderr);
	return 1;
}
