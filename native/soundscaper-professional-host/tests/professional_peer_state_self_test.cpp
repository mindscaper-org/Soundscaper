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
	uint32_t renders = 0u;
	soundscaper_pro_status renderFault = SOUNDSCAPER_PRO_OK;
	const Writer *renderReply = nullptr;
	size_t replyCapacity = 0u;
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
uint32_t soundscaper_pro_plugin_latency(soundscaper_pro_plugin_instance *instance)
{
	if (instance->renderReply != nullptr) instance->replyCapacity = instance->renderReply->bytes().capacity();
	return 32u;
}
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
soundscaper_pro_status soundscaper_pro_plugin_ara_render(soundscaper_pro_plugin_instance *instance, uint32_t start,
	float **planes, uint32_t channels, uint32_t frames)
{
	++instance->renders;
	if (instance->renderFault != SOUNDSCAPER_PRO_OK) return instance->renderFault;
	if (start != 12u || frames != 4u) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
	for (uint32_t channel = 0u; channel < channels; ++channel) {
		planes[channel][0] = -0.0F;
		planes[channel][1] = static_cast<float>(channel + 1u);
	}
	return SOUNDSCAPER_PRO_OK;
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

Writer araRenderRequest(uint32_t frames, uint32_t channels)
{
	Writer request;
	request.unsigned32(12u); request.unsigned32(frames); request.unsigned32(channels);
	return request;
}

bool checkAraRender()
{
	soundscaper_pro_plugin_instance plugin;
	for (const uint32_t channels : { 1u, 2u, 64u }) {
		const auto request = araRenderRequest(4u, channels);
		Reader reader(request.bytes());
		Writer reply, expected;
		expected.unsigned32(32u); expected.unsigned32(channels);
		for (uint32_t channel = 0u; channel < channels; ++channel) {
			expected.floats({ -0.0F, static_cast<float>(channel + 1u), 0.0F, 0.0F });
		}
		plugin.renderReply = &reply;
		const auto status = soundscaper::professional::dispatchAraPeer(16u, &plugin, reader, reply);
		plugin.renderReply = nullptr;
		if (status != SOUNDSCAPER_PRO_OK || !reader.done() || reply.bytes() != expected.bytes()
			|| plugin.replyCapacity < expected.bytes().size()) return false;
	}
	plugin.renderFault = SOUNDSCAPER_PRO_MODE_REFUSED;
	const auto request = araRenderRequest(4u, 2u);
	Reader reader(request.bytes());
	Writer reply;
	const auto calls = plugin.renders;
	if (soundscaper::professional::dispatchAraPeer(16u, &plugin, reader, reply) != SOUNDSCAPER_PRO_MODE_REFUSED
		|| !reader.done() || !reply.bytes().empty() || reply.bytes().capacity() != 0u || plugin.renders != calls + 1u) {
		return false;
	}
	const auto empty = araRenderRequest(0u, 2u);
	Reader malformed(empty.bytes());
	return soundscaper::professional::dispatchAraPeer(16u, &plugin, malformed, reply) == SOUNDSCAPER_PRO_PLUGIN_MALFORMED
		&& plugin.renders == calls + 1u && reply.bytes().empty();
}

int main()
{
	if (checkCapture(writePeerPluginState) && checkCapture(captureAra) && checkAraRender()) return 0;
	std::fputs("Professional peer state or ARA render check failed.\n", stderr);
	return 1;
}
