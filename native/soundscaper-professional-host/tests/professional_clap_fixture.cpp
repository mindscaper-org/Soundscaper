/* SPDX-License-Identifier: AGPL-3.0-only */

/** Deterministic, redistributable CLAP fixture for the installed peer canary. */

#include <clap/clap.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <new>
#include <thread>

namespace {

constexpr uint32_t fixtureLatency = 32u;
constexpr char fixtureId[] = "org.soundscaper.fixture.deterministic-gain";
constexpr const char *fixtureFeatures[] = { CLAP_PLUGIN_FEATURE_AUDIO_EFFECT, nullptr };

const clap_plugin_descriptor_t descriptor{
	CLAP_VERSION,
	fixtureId,
	"Soundscaper deterministic gain fixture",
	"Soundscaper",
	"https://soundscaper.org",
	"",
	"",
	"1.0.0",
	"Doubles two-channel input and persists one exact gain value.",
	fixtureFeatures,
};

struct Parameter {
	const char *name;
	double minimum;
	double maximum;
	bool stepped = false;
	bool hidden = false;
};

constexpr std::array parameters{
	Parameter{"Bipolar modulation", -0.5, 0.3},
	Parameter{"Bipolar steps", -3.0, 7.0, true},
	Parameter{"", 0.0, 1.0}, // An unnamed control still has a stable parameter ID.
	Parameter{"Signed zero", -0.0, 1.0},
	Parameter{"Small positive maximum", -1.0, 0x1p-60},
	Parameter{"Inactive filter mode", 0.0, 1.0, false, true},
};

struct Instance {
	clap_plugin_t plugin{};
	std::thread::id mainThread;
	float gain = 2.0F;
	std::array<double, parameters.size()> values{};
};

Instance &instance(const clap_plugin_t *plugin)
{
	return *static_cast<Instance *>(plugin->plugin_data);
}

bool init(const clap_plugin_t *plugin)
{
	instance(plugin).mainThread = std::this_thread::get_id();
	return true;
}
void destroy(const clap_plugin_t *plugin) { delete &instance(plugin); }
bool activate(const clap_plugin_t *, double sampleRate, uint32_t minimum, uint32_t maximum)
{
	return sampleRate >= 8'000.0 && sampleRate <= 768'000.0
		&& minimum > 0u && maximum >= minimum && maximum <= 65'536u;
}
void deactivate(const clap_plugin_t *) {}
bool start(const clap_plugin_t *) { return true; }
void stop(const clap_plugin_t *) {}
void reset(const clap_plugin_t *) {}

clap_process_status process(const clap_plugin_t *plugin, const clap_process_t *request)
{
	if (request == nullptr || request->frames_count == 0u
		|| request->audio_inputs_count != 1u || request->audio_outputs_count != 1u
		|| request->audio_inputs == nullptr || request->audio_outputs == nullptr
		|| request->audio_inputs[0].channel_count != 2u
		|| request->audio_outputs[0].channel_count != 2u
		|| request->audio_inputs[0].data32 == nullptr
		|| request->audio_outputs[0].data32 == nullptr) return CLAP_PROCESS_ERROR;
	for (uint32_t channel = 0u; channel < 2u; ++channel) {
		const float *input = request->audio_inputs[0].data32[channel];
		float *output = request->audio_outputs[0].data32[channel];
		if (input == nullptr || output == nullptr) return CLAP_PROCESS_ERROR;
		for (uint32_t frame = 0u; frame < request->frames_count; ++frame) {
			output[frame] = input[frame] * instance(plugin).gain;
		}
	}
	return CLAP_PROCESS_CONTINUE;
}

uint32_t portCount(const clap_plugin_t *, bool) { return 1u; }
bool port(const clap_plugin_t *, uint32_t index, bool input, clap_audio_port_info_t *info)
{
	if (index != 0u || info == nullptr) return false;
	*info = clap_audio_port_info_t{};
	info->id = input ? 1u : 2u;
	std::strncpy(info->name, input ? "Input" : "Output", sizeof(info->name) - 1u);
	info->flags = CLAP_AUDIO_PORT_IS_MAIN;
	info->channel_count = 2u;
	info->port_type = CLAP_PORT_STEREO;
	info->in_place_pair = CLAP_INVALID_ID;
	return true;
}

uint32_t latency(const clap_plugin_t *plugin)
{
	return std::this_thread::get_id() == instance(plugin).mainThread ? fixtureLatency : 0u;
}

bool save(const clap_plugin_t *plugin, const clap_ostream_t *stream)
{
	if (stream == nullptr || stream->write == nullptr) return false;
#if defined(SOUNDSCAPER_CLAP_TEST_EMPTY_STATE)
	const float gain = instance(plugin).gain;
	if (gain == 3.0F) {
		stream->write(stream, &gain, sizeof(gain));
		return false;
	}
	if (gain == 3.5F) return false;
	if (gain == 4.0F) {
		constexpr std::array<uint8_t, 4u * 1024u> chunk{};
		for (size_t offset = 0u; offset <= 16u * 1024u * 1024u; offset += chunk.size()) {
			if (stream->write(stream, chunk.data(), chunk.size()) != static_cast<int64_t>(chunk.size())) return false;
		}
	}
	return true;
#else
	const float gain = instance(plugin).gain;
	return stream->write(stream, &gain, sizeof(gain)) == static_cast<int64_t>(sizeof(gain));
#endif
}

bool load(const clap_plugin_t *plugin, const clap_istream_t *stream)
{
	if (stream == nullptr || stream->read == nullptr) return false;
	float gain = 0.0F;
	if (stream->read(stream, &gain, sizeof(gain)) != static_cast<int64_t>(sizeof(gain))
		|| !(gain >= 0.25F && gain <= 4.0F)) return false;
	instance(plugin).gain = gain;
	return true;
}

const clap_plugin_audio_ports_t audioPorts{portCount, port};
const clap_plugin_latency_t latencyExtension{latency};
const clap_plugin_state_t stateExtension{save, load};

uint32_t parameterCount(const clap_plugin_t *) { return static_cast<uint32_t>(parameters.size()); }

bool parameterInfo(const clap_plugin_t *, uint32_t index, clap_param_info_t *info)
{
	if (index >= parameters.size() || info == nullptr) return false;
	const auto &parameter = parameters[index];
	*info = {};
	info->id = index;
	info->flags = CLAP_PARAM_IS_AUTOMATABLE;
	if (parameter.stepped) info->flags |= CLAP_PARAM_IS_STEPPED;
	if (parameter.hidden) info->flags |= CLAP_PARAM_IS_HIDDEN;
	std::strncpy(info->name, parameter.name, sizeof(info->name) - 1u);
	info->min_value = parameter.minimum;
	info->max_value = parameter.maximum;
	return true;
}

bool parameterValue(const clap_plugin_t *plugin, clap_id id, double *value)
{
	if (id >= parameters.size() || value == nullptr) return false;
	*value = instance(plugin).values[id];
	return true;
}

void flushParameters(const clap_plugin_t *plugin, const clap_input_events_t *input, const clap_output_events_t *)
{
	for (uint32_t index = 0u, count = input->size(input); index < count; ++index) {
		const auto *header = input->get(input, index);
		if (header == nullptr || header->type != CLAP_EVENT_PARAM_VALUE || header->space_id != CLAP_CORE_EVENT_SPACE_ID
			|| header->size < sizeof(clap_event_param_value_t)) continue;
		const auto &event = *reinterpret_cast<const clap_event_param_value_t *>(header);
		if (event.param_id >= parameters.size() || !std::isfinite(event.value)) continue;
		const auto &parameter = parameters[event.param_id];
		if (event.value < parameter.minimum || event.value > parameter.maximum
			|| (parameter.stepped && std::trunc(event.value) != event.value)) continue;
		auto &value = instance(plugin);
		value.values[event.param_id] = event.value;
		if (event.param_id == 0u) value.gain = static_cast<float>(2.0 + event.value);
		if (event.param_id == 3u || event.param_id == 4u) value.gain = static_cast<float>(event.value);
	}
}

const clap_plugin_params_t paramsExtension{parameterCount, parameterInfo, parameterValue, nullptr, nullptr, flushParameters};

const void *extension(const clap_plugin_t *, const char *id)
{
	if (id == nullptr) return nullptr;
	if (std::strcmp(id, CLAP_EXT_AUDIO_PORTS) == 0) return &audioPorts;
	if (std::strcmp(id, CLAP_EXT_LATENCY) == 0) return &latencyExtension;
	if (std::strcmp(id, CLAP_EXT_STATE) == 0) return &stateExtension;
	if (std::strcmp(id, CLAP_EXT_PARAMS) == 0) return &paramsExtension;
	return nullptr;
}

void mainThread(const clap_plugin_t *) {}

uint32_t count(const clap_plugin_factory_t *) { return 1u; }
const clap_plugin_descriptor_t *describe(const clap_plugin_factory_t *, uint32_t index)
{
	return index == 0u ? &descriptor : nullptr;
}

const clap_plugin_t *create(
	const clap_plugin_factory_t *, const clap_host_t *, const char *pluginId)
{
	if (pluginId == nullptr || std::strcmp(pluginId, fixtureId) != 0) return nullptr;
	auto *value = new (std::nothrow) Instance();
	if (value == nullptr) return nullptr;
	value->plugin = clap_plugin_t{
		&descriptor,
		value,
		init,
		destroy,
		activate,
		deactivate,
		start,
		stop,
		reset,
		process,
		extension,
		mainThread,
	};
	return &value->plugin;
}

const clap_plugin_factory_t factory{count, describe, create};
bool entryInit(const char *path) { return path != nullptr && path[0] != '\0'; }
void entryDeinit() {}
const void *getFactory(const char *id)
{
	return id != nullptr && std::strcmp(id, CLAP_PLUGIN_FACTORY_ID) == 0 ? &factory : nullptr;
}

} // namespace

extern "C" CLAP_EXPORT const clap_plugin_entry_t clap_entry{
	CLAP_VERSION,
	entryInit,
	entryDeinit,
	getFactory,
};
