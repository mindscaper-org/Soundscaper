/* SPDX-License-Identifier: AGPL-3.0-only */

#include "direct_clap_audio_ports.h"

#include <cstdio>
#include <cstring>

namespace {

struct Ports {
	uint32_t inputs = 1u, outputs = 1u;
	uint32_t inputChannels = 2u, outputChannels = 2u;
	bool main = true;
};

const Ports &ports(const clap_plugin_t *plugin) { return *static_cast<const Ports *>(plugin->plugin_data); }

uint32_t CLAP_ABI count(const clap_plugin_t *plugin, bool input)
{
	return input ? ports(plugin).inputs : ports(plugin).outputs;
}

bool CLAP_ABI get(const clap_plugin_t *plugin, uint32_t index, bool input, clap_audio_port_info_t *info)
{
	if (index >= count(plugin, input)) return false;
	info->flags = ports(plugin).main && index == 0u ? static_cast<uint32_t>(CLAP_AUDIO_PORT_IS_MAIN) : 0u;
	info->channel_count = input ? ports(plugin).inputChannels : ports(plugin).outputChannels;
	return true;
}

const clap_plugin_audio_ports_t audioPorts{ count, get };

const void *CLAP_ABI extension(const clap_plugin_t *, const char *id)
{
	return std::strcmp(id, CLAP_EXT_AUDIO_PORTS) == 0 ? &audioPorts : nullptr;
}

bool check(Ports fixture, bool expected)
{
	clap_plugin_t plugin{};
	plugin.plugin_data = &fixture;
	plugin.get_extension = extension;
	soundscaper::ClapAudioTopology topology;
	const bool admitted = soundscaper::readClapAudioTopology(&plugin, topology);
	if (admitted != expected) {
		std::fprintf(stderr, "CLAP topology %u inputs/%u outputs admitted=%d expected=%d\n",
			fixture.inputs, fixture.outputs, admitted, expected);
		return false;
	}
	return !admitted || (topology.inputChannels == (fixture.inputs ? fixture.inputChannels : 0u)
		&& topology.outputChannels == fixture.outputChannels);
}

} // namespace

int main()
{
	const bool stereo = check({}, true);
	const bool singleUnflagged = check({ .main = false }, true);
	const bool outputOnly = check({ .inputs = 0u }, true);
	const bool sidechain = check({ .inputs = 2u }, false);
	const bool auxiliaryOutput = check({ .outputs = 2u }, false);
	const bool emptyInput = check({ .inputChannels = 0u }, false);
	const bool noOutput = check({ .outputs = 0u }, false);
	return stereo && singleUnflagged && outputOnly && sidechain && auxiliaryOutput && emptyInput && noOutput ? 0 : 1;
}
