/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_peer_audio.h"

#include <bit>
#include <cstdio>
#include <vector>

using soundscaper::professional::codec::Reader;
using soundscaper::professional::codec::Writer;
using soundscaper::professional::PeerPluginAudio;

struct soundscaper_pro_plugin_instance {
	uint32_t calls = 0u;
	soundscaper_pro_status processStatus = SOUNDSCAPER_PRO_OK;
	const Writer *reply = nullptr;
	const uint8_t *reservedReply = nullptr;
	size_t replyCapacity = 0u;
};

soundscaper_pro_status soundscaper_pro_plugin_process(soundscaper_pro_plugin_instance *plugin,
	const float *const *inputs, uint32_t inputCount, float **outputs, uint32_t outputCount, uint32_t frames)
{
	++plugin->calls;
	if (plugin->processStatus != SOUNDSCAPER_PRO_OK) return plugin->processStatus;
	if (inputCount != 2u || outputCount != 2u || frames != 4u) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
	for (uint32_t channel = 0u; channel < outputCount; ++channel) {
		outputs[channel][0] = inputs[channel][0];
		if (plugin->calls == 1u) outputs[channel][3] = 0.75f;
	}
	return SOUNDSCAPER_PRO_OK;
}

uint32_t soundscaper_pro_plugin_latency(soundscaper_pro_plugin_instance *plugin)
{
	if (plugin->reply != nullptr) {
		plugin->reservedReply = plugin->reply->bytes().data();
		plugin->replyCapacity = plugin->reply->bytes().capacity();
	}
	return 48u;
}

Writer stereoRequest(float left)
{
	Writer request;
	request.unsigned32(4u);
	request.unsigned32(2u);
	request.floats({ left, 0.0f, 0.0f, 0.0f });
	request.floats({ 0.25f, 0.0f, 0.0f, 0.0f });
	request.unsigned32(2u);
	return request;
}

bool stereo(PeerPluginAudio &audio, soundscaper_pro_plugin_instance &plugin, float left, float last)
{
	const auto request = stereoRequest(left);
	Writer result;
	Reader source(request.bytes());
	plugin.reply = &result;
	const auto processed = audio.process(&plugin, source, result, 2u, 2u);
	plugin.reply = nullptr;
	constexpr size_t stereoReplyBytes = 2u * sizeof(uint32_t) + 8u * sizeof(float);
	if (processed != SOUNDSCAPER_PRO_OK || plugin.replyCapacity < stereoReplyBytes
		|| plugin.reservedReply != result.bytes().data() || result.bytes().size() != stereoReplyBytes) return false;
	Reader response(result.bytes());
	uint32_t latency = 0u, outputCount = 0u;
	std::vector<float> outputLeft, outputRight;
	return response.unsigned32(latency) && latency == 48u && response.unsigned32(outputCount) && outputCount == 2u
		&& response.floats(outputLeft, 4u) && response.floats(outputRight, 4u) && response.done()
		&& outputLeft == std::vector<float> { left, 0.0f, 0.0f, last }
		&& std::bit_cast<uint32_t>(outputLeft[0]) == std::bit_cast<uint32_t>(left)
		&& outputRight == std::vector<float> { 0.25f, 0.0f, 0.0f, last };
}

bool returnsDspFailureWithoutReply(PeerPluginAudio &audio)
{
	soundscaper_pro_plugin_instance plugin;
	plugin.processStatus = SOUNDSCAPER_PRO_FORMAT_REFUSED;
	const auto request = stereoRequest(0.5f);
	Writer result;
	const auto capacity = result.bytes().capacity();
	Reader source(request.bytes());
	return audio.process(&plugin, source, result, 2u, 2u) == SOUNDSCAPER_PRO_FORMAT_REFUSED
		&& source.done() && plugin.calls == 1u && result.bytes().empty() && result.bytes().capacity() == capacity;
}

bool refuseOversized(PeerPluginAudio &audio, soundscaper_pro_plugin_instance &plugin)
{
	Writer request, result;
	request.unsigned32(65'536u);
	request.unsigned32(0u);
	request.unsigned32(64u);
	Reader source(request.bytes());
	const auto calls = plugin.calls;
	return audio.process(&plugin, source, result, 0u, 64u) == SOUNDSCAPER_PRO_STATE_TOO_LARGE
		&& source.done() && result.bytes().empty() && plugin.calls == calls;
}

bool respectsExistingReplyBytes()
{
	Writer reply;
	if (!reply.byte(0x5au)) return false;
	const auto capacity = reply.bytes().capacity();
	reply.reserveAdditional(soundscaper::professional::codec::maximumFrameBytes);
	return reply.bytes().capacity() == capacity && reply.bytes() == std::vector<uint8_t>{0x5au};
}

int main()
{
	PeerPluginAudio audio;
	soundscaper_pro_plugin_instance plugin;
	if (stereo(audio, plugin, 0.5f, 0.75f) && stereo(audio, plugin, -0.0f, 0.0f)
		&& refuseOversized(audio, plugin) && returnsDspFailureWithoutReply(audio) && respectsExistingReplyBytes()) return 0;
	std::fputs("Professional peer audio block check failed.\n", stderr);
	return 1;
}
