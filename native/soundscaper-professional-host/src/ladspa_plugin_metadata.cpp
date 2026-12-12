/* SPDX-License-Identifier: AGPL-3.0-only */

#include "ladspa_plugin_metadata.h"

#include <ladspa.h>

#include <dlfcn.h>

#include <memory>

namespace soundscaper {

soundscaper_pro_status readLadspaNativeId(const std::string &path, uint32_t descriptorIndex, int32_t &nativeId)
{
	return readLadspaNativeDescriptor(path, descriptorIndex, nativeId, nullptr);
}

soundscaper_pro_status readLadspaNativeDescriptor(
	const std::string &path, uint32_t descriptorIndex, int32_t &nativeId, LadspaAudioTopology *topology)
{
	using Library = std::unique_ptr<void, int (*)(void *)>;
	Library library(dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL), dlclose);
	if (library == nullptr) return SOUNDSCAPER_PRO_PLUGIN_UNREADABLE;
	using DescriptorFunction = const LADSPA_Descriptor *(*)(unsigned long);
	auto function = reinterpret_cast<DescriptorFunction>(dlsym(library.get(), "ladspa_descriptor"));
	if (function == nullptr) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	const auto *descriptor = function(descriptorIndex);
	if (descriptor == nullptr || descriptor->UniqueID == 0 || descriptor->UniqueID > UINT32_MAX) {
		return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	}
	if (topology != nullptr) {
		if (descriptor->PortCount > SOUNDSCAPER_PRO_MAX_CHANNELS
			|| (descriptor->PortCount != 0u && descriptor->PortDescriptors == nullptr)) {
			return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
		}
		LadspaAudioTopology ports;
		for (unsigned long index = 0u; index < descriptor->PortCount; ++index) {
			const auto port = descriptor->PortDescriptors[index];
			if (!LADSPA_IS_PORT_AUDIO(port)) continue;
			const bool input = LADSPA_IS_PORT_INPUT(port);
			const bool output = LADSPA_IS_PORT_OUTPUT(port);
			if (input == output || LADSPA_IS_PORT_CONTROL(port)) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
			if (input) ++ports.inputs;
			else ++ports.outputs;
		}
		*topology = ports;
	}
	nativeId = static_cast<int32_t>(static_cast<uint32_t>(descriptor->UniqueID));
	return SOUNDSCAPER_PRO_OK;
}

soundscaper_pro_status inspectLadspaParameters(
	const std::string &path, uint32_t descriptorIndex, std::vector<LadspaParameterHint> &hints)
{
	hints.clear();
	using Library = std::unique_ptr<void, int (*)(void *)>;
	Library library(dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL), dlclose);
	if (library == nullptr) return SOUNDSCAPER_PRO_PLUGIN_UNREADABLE;
	using DescriptorFunction = const LADSPA_Descriptor *(*)(unsigned long);
	auto descriptorFunction = reinterpret_cast<DescriptorFunction>(dlsym(library.get(), "ladspa_descriptor"));
	if (descriptorFunction == nullptr) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	const LADSPA_Descriptor *descriptor = descriptorFunction(descriptorIndex);
	if (descriptor == nullptr || descriptor->PortCount > SOUNDSCAPER_PRO_MAX_CHANNELS
		|| descriptor->PortDescriptors == nullptr || descriptor->PortRangeHints == nullptr) {
		return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	}
	for (uint32_t port = 0u; port < descriptor->PortCount; ++port) {
		const auto portDescriptor = descriptor->PortDescriptors[port];
		if (!LADSPA_IS_PORT_CONTROL(portDescriptor) || !LADSPA_IS_PORT_INPUT(portDescriptor)) continue;
		const auto range = descriptor->PortRangeHints[port].HintDescriptor;
		uint32_t flags = SOUNDSCAPER_PRO_PARAMETER_AUTOMATABLE;
		if (LADSPA_IS_HINT_TOGGLED(range)) flags |= SOUNDSCAPER_PRO_PARAMETER_BOOLEAN;
		if (LADSPA_IS_HINT_INTEGER(range)) flags |= SOUNDSCAPER_PRO_PARAMETER_INTEGER;
		if (LADSPA_IS_HINT_LOGARITHMIC(range)) flags |= SOUNDSCAPER_PRO_PARAMETER_LOGARITHMIC;
		hints.push_back({ port, flags });
		if (hints.size() > SOUNDSCAPER_PRO_MAX_PLUGIN_PARAMETERS) {
			return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
		}
	}
	return SOUNDSCAPER_PRO_OK;
}

} // namespace soundscaper
