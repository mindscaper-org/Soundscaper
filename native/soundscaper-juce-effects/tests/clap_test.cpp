/* SPDX-License-Identifier: AGPL-3.0-only */
#include <juce_core/juce_core.h>
#include "catalog.h"
#include <clap/clap.h>
#include <array>
#include <cmath>
#include <cstring>
#include <iostream>
#include <stdexcept>

void require(bool value, const char *message) { if (!value) throw std::runtime_error(message); }

void checkWaveshaperDrive(const clap_plugin_factory_t &factory, const clap_host_t &host)
{
	const auto *plugin = factory.create_plugin(&factory, &host, "org.soundscaper.juce.waveshaper");
	require(plugin && plugin->init(plugin) && plugin->activate(plugin, 48000, 1, 32)
		&& plugin->start_processing(plugin), "activate Waveshaper");
	struct Guard {
		const clap_plugin_t *plugin;
		~Guard() { plugin->stop_processing(plugin); plugin->deactivate(plugin); plugin->destroy(plugin); }
	} guard{plugin};
	std::array<float, 32> left, right;
	float *planes[]{left.data(), right.data()};
	clap_audio_buffer_t input{}, output{};
	input.data32 = planes; output.data32 = planes; input.channel_count = output.channel_count = 2;
	clap_process_t process{};
	process.frames_count = left.size(); process.audio_inputs = &input; process.audio_outputs = &output;
	process.audio_inputs_count = process.audio_outputs_count = 1;
	const auto render = [&](const clap_input_events_t *events) {
		left.fill(0.25F); right.fill(-0.25F);
		left[0] = -0.0F; right[0] = 0.0F;
		process.in_events = events;
		require(plugin->process(plugin, &process) == CLAP_PROCESS_CONTINUE, "render Waveshaper");
		require(std::signbit(left[0]) && !std::signbit(right[0]), "wet Waveshaper preserves signed zero");
	};
	render(nullptr);
	const float initial = left[1];
	require(initial > 0.7F && right[1] == -initial, "use the initial stereo drive");
	clap_event_param_value_t event{};
	event.header = {sizeof(event), 8, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_PARAM_VALUE, 0};
	clap_input_events_t events{&event, [](const auto *) -> uint32_t { return 1; },
		[](const clap_input_events_t *events, uint32_t) -> const clap_event_header_t * {
			return &static_cast<const clap_event_param_value_t *>(events->ctx)->header;
		}};
	render(&events);
	for (uint32_t frame = 1; frame < event.header.time; ++frame) {
		require(left[frame] == initial && right[frame] == -initial, "drive automation preserves preceding samples");
	}
	require(left[8] < initial && left.back() < left[8], "drive ramps from the event offset");
	plugin->reset(plugin);
	render(nullptr);
	require(std::abs(left[1] - std::tanh(0.25F)) < 1e-6F && right[1] == -left[1],
		"reset keeps the zero-decibel drive");
}

int main(int argc, char **argv)
{
	try {
		require(argc == 2, "library path");
		juce::DynamicLibrary library;
		require(library.open(juce::String(argv[1])), "load CLAP");
		const auto *entry = static_cast<const clap_plugin_entry_t *>(library.getFunction("clap_entry"));
		require(entry && entry->init(argv[1]), "CLAP entry");
		const auto *factory = static_cast<const clap_plugin_factory_t *>(entry->get_factory(CLAP_PLUGIN_FACTORY_ID));
		require(factory && factory->get_plugin_count(factory) == 18, "CLAP factory exposes every JUCE effect");
		clap_host_t host{}; host.clap_version = CLAP_VERSION;
		for (uint32_t index = 0; index < factory->get_plugin_count(factory); ++index) {
			const auto &spec = soundscaper::effects::effectCatalog[index];
			const auto *descriptor = factory->get_plugin_descriptor(factory, index);
			require(descriptor && std::strcmp(descriptor->id, spec.id) == 0, "stable catalogue identity");
			const auto *effect = factory->create_plugin(factory, &host, descriptor->id);
			require(effect && effect->init(effect) && effect->activate(effect, 48000, 1, 128), "activate catalogue member");
			const auto *parameters = static_cast<const clap_plugin_params_t *>(effect->get_extension(effect, CLAP_EXT_PARAMS));
			require(parameters && parameters->count(effect) == spec.parameterCount, "catalogue parameter count");
			for (uint32_t id = 0; id < spec.parameterCount; ++id) {
				clap_param_info_t info{}; double value = -1; std::array<char, 128> text{};
				require(parameters->get_info(effect, id, &info) && parameters->get_value(effect, info.id, &value)
					&& std::abs(value - info.default_value) < 1e-6 && parameters->value_to_text(effect, info.id, value, text.data(), text.size()), "parameter metadata and defaults");
				double parsed = -1.0;
				std::array<char, 128> parsedText{};
				if (!parameters->text_to_value(effect, info.id, text.data(), &parsed)
					|| !parameters->value_to_text(effect, info.id, parsed, parsedText.data(), parsedText.size())
					|| std::strcmp(text.data(), parsedText.data()) != 0) {
					std::cerr << descriptor->id << ' ' << info.name << " displayed '" << text.data()
						<< "' and parsed " << parsed << " for value " << value << '\n';
					require(false, "displayed parameter defaults round trip through text input");
				}
				if (spec.parameters[id].choiceCount > 1) {
					require((info.flags & CLAP_PARAM_IS_STEPPED) && info.max_value == spec.parameters[id].choiceCount - 1, "enum metadata");
					require(parameters->value_to_text(effect, info.id, info.max_value, text.data(), text.size())
						&& parameters->text_to_value(effect, info.id, text.data(), &parsed) && parsed == info.max_value,
						"displayed last choice round trips through text input");
					clap_event_param_value_t change{};
					change.header = {sizeof(change), 0, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_PARAM_VALUE, 0};
					change.param_id = info.id; change.value = info.max_value;
					clap_input_events_t events{&change, [](const auto *) -> uint32_t { return 1; },
						[](const clap_input_events_t *events, uint32_t) -> const clap_event_header_t * { return &static_cast<const clap_event_param_value_t *>(events->ctx)->header; }};
					parameters->flush(effect, &events, nullptr);
					require(parameters->get_value(effect, info.id, &value) && value == info.max_value, "enum physical values round trip");
				}
			}
			const auto *latency = static_cast<const clap_plugin_latency_t *>(effect->get_extension(effect, CLAP_EXT_LATENCY));
			require(latency && latency->get(effect) == (index == 14 ? 32u : 0u), "reported FIR latency");
			effect->deactivate(effect); effect->destroy(effect);
		}
		const auto *plugin = factory->create_plugin(factory, &host, "org.soundscaper.juce.gain");
		require(plugin && plugin->init(plugin) && plugin->activate(plugin, 48000, 1, 128)
			&& plugin->start_processing(plugin), "activate");
		struct Guard {
			const clap_plugin_t *plugin; const clap_plugin_entry_t *entry;
			~Guard() { plugin->stop_processing(plugin); plugin->deactivate(plugin); plugin->destroy(plugin); entry->deinit(); }
		} guard{plugin, entry};
		const auto *gainParameters = static_cast<const clap_plugin_params_t *>(plugin->get_extension(plugin, CLAP_EXT_PARAMS));
		double parsed = -99.0;
		require(gainParameters->text_to_value(plugin, 0u, " +3 db ", &parsed) && parsed == 0.875,
			"parse signed gain with units and whitespace");
		require(gainParameters->text_to_value(plugin, 0u, "-60", &parsed) && parsed == 0.0,
			"parse a bare gain endpoint");
		for (const char *invalid : {"nan", "1oops", "+", "-61 dB", "+13 dB", "1e", "1.2.3dB", "dB"}) {
			parsed = -99.0;
			require(!gainParameters->text_to_value(plugin, 0u, invalid, &parsed) && parsed == -99.0,
				"invalid text leaves the output value unchanged");
		}
		std::array<float, 17> left, right;
		left.fill(1); right.fill(1);
		float *planes[]{left.data(), right.data()};
		clap_audio_buffer_t input{}, output{};
		input.data32 = planes; output.data32 = planes; input.channel_count = output.channel_count = 2;
		clap_event_param_value_t event{};
		event.header = {sizeof(event), 8, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_PARAM_VALUE, 0};
		event.param_id = 0;
		require(gainParameters->text_to_value(plugin, event.param_id, "-60 dB", &event.value),
			"use the typed gain in a sample-offset automation event");
		clap_input_events_t events{&event,
			[](const clap_input_events_t *) -> uint32_t { return 1; },
			[](const clap_input_events_t *events, uint32_t) -> const clap_event_header_t * {
				return &static_cast<const clap_event_param_value_t *>(events->ctx)->header;
			}};
		clap_process_t process{};
		process.frames_count = 17; process.audio_inputs = &input; process.audio_outputs = &output;
		process.audio_inputs_count = process.audio_outputs_count = 1; process.in_events = &events;
		require(plugin->process(plugin, &process) != CLAP_PROCESS_ERROR, "process automation");
		for (int frame = 0; frame < 8; ++frame) require(std::abs(left[frame] - 1) < 1e-6f, "automation changed earlier samples");
		require(left[8] < left[7] && left[16] < left[8], "gain smoothing starts at the event offset");
		plugin->reset(plugin);
		checkWaveshaperDrive(*factory, host);
		std::cout << "CLAP sample-offset automation and in-place processing passed\n";
		return 0;
	} catch (const std::exception &e) { std::cerr << e.what() << '\n'; return 1; }
}
