/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_host_api.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <limits>
#include <string>
#include <vector>

namespace {

int fail(const char *message)
{
	std::cerr << message << '\n';
	return 1;
}

const soundscaper_pro_plugin_parameter *named(
	const std::vector<soundscaper_pro_plugin_parameter> &parameters, const char *name)
{
	const auto found = std::find_if(parameters.begin(), parameters.end(), [&](const auto &parameter) {
		return std::strcmp(parameter.name, name) == 0;
	});
	return found == parameters.end() ? nullptr : &*found;
}

uint32_t indexOf(
	const std::vector<soundscaper_pro_plugin_parameter> &parameters,
	const soundscaper_pro_plugin_parameter *parameter)
{
	return static_cast<uint32_t>(parameter - parameters.data());
}

bool near(double left, double right) { return std::abs(left - right) < 0.0001; }

struct InstanceGuard {
	soundscaper_pro_plugin_instance *value;
	~InstanceGuard() { soundscaper_pro_plugin_close(value); }
};

} // namespace

int main(int argc, char **argv)
{
	if (argc != 2) return fail("The LADSPA fixture path is required.");
	size_t count = 0u;
	auto status = soundscaper_pro_plugin_scan("ladspa", argv[1], nullptr, 0u, &count);
	if (status != SOUNDSCAPER_PRO_OK || count != 2u) return fail("LADSPA scan failed.");
	std::vector<soundscaper_pro_plugin_description> descriptions(count);
	status = soundscaper_pro_plugin_scan("ladspa", argv[1], descriptions.data(), descriptions.size(), &count);
	if (status != SOUNDSCAPER_PRO_OK || count != 2u
		|| std::strcmp(descriptions[0].format, "ladspa") != 0
		|| std::strcmp(descriptions[0].stable_id, "ladspa:00067932") != 0
		|| descriptions[0].input_channels != 2u || descriptions[0].output_channels != 2u) {
		return fail("The LADSPA descriptor was not preserved.");
	}
	const auto &mono = descriptions[1];
	if (std::strcmp(mono.format, "ladspa") != 0 || std::strcmp(mono.stable_id, "ladspa:00067933") != 0
		|| mono.input_channels != 1u || mono.output_channels != 1u) {
		return fail("LADSPA scan did not preserve the second descriptor's mono topology.");
	}
	for (const double rate : {44100.0, 48000.0, 96000.0}) {
		InstanceGuard monoInstance{};
		status = soundscaper_pro_plugin_open("ladspa", argv[1], mono.stable_id, rate, 16u, &monoInstance.value);
		uint32_t inputs = 0u, outputs = 0u;
		if (status != SOUNDSCAPER_PRO_OK
			|| soundscaper_pro_plugin_audio_topology(monoInstance.value, &inputs, &outputs) != SOUNDSCAPER_PRO_OK
			|| inputs != mono.input_channels || outputs != mono.output_channels) {
			return fail("LADSPA open did not select the scanned mono descriptor.");
		}
		const std::array<float, 4u> input{ -0.0f, 0.125f, -0.5f, 0.25f };
		std::array<float, 4u> output{};
		const float *inputPlanes[] = { input.data() };
		float *outputPlanes[] = { output.data() };
		if (soundscaper_pro_plugin_process(monoInstance.value, inputPlanes, 1u, outputPlanes, 1u, input.size())
			!= SOUNDSCAPER_PRO_OK) return fail("LADSPA mono processing failed.");
		const float gain = static_cast<float>(rate) / 24000.0f;
		for (std::size_t frame = 0u; frame < input.size(); ++frame) {
			const float expected = input[frame] * gain;
			if (std::memcmp(&output[frame], &expected, sizeof(expected)) != 0) {
				return fail("The LADSPA vendor received the wrong native sample rate.");
			}
		}
	}
	InstanceGuard refusedRate{};
	if (soundscaper_pro_plugin_open("ladspa", argv[1], mono.stable_id, 32000.0, 16u, &refusedRate.value)
		== SOUNDSCAPER_PRO_OK || refusedRate.value != nullptr) return fail("LADSPA ignored the vendor's sample-rate refusal.");

	soundscaper_pro_plugin_instance *instance = nullptr;
	status = soundscaper_pro_plugin_open("ladspa", argv[1], descriptions[0].stable_id,
		48000.0, 16u, &instance);
	if (status != SOUNDSCAPER_PRO_OK || instance == nullptr) return fail("LADSPA open failed.");
	InstanceGuard instanceGuard{ instance };

	const std::array<float, 4> left{ 1.0F, -2.0F, 3.0F, -0.0F };
	const std::array<float, 4> right{ 0.5F, 1.0F, -0.5F, -1.0F };
	std::array<float, 4> outputLeft{}, outputRight{};
	const float *inputs[]{ left.data(), right.data() };
	float *outputs[]{ outputLeft.data(), outputRight.data() };
	status = soundscaper_pro_plugin_process(instance, inputs, 2u, outputs, 2u, 4u);
	if (status != SOUNDSCAPER_PRO_OK
		|| std::memcmp(outputLeft.data(), left.data(), sizeof(left)) != 0
		|| std::memcmp(outputRight.data(), right.data(), sizeof(right)) != 0) {
		std::cerr << "LADSPA rounded integer default should preserve unity gain (first output " << outputLeft[0] << ").\n";
		return 1;
	}

	soundscaper_pro_plugin_capability_report capabilities{};
	status = soundscaper_pro_plugin_get_capabilities(instance, &capabilities);
	if (status != SOUNDSCAPER_PRO_OK || capabilities.parameter_count != 4u
		|| capabilities.has_vendor_ui != 0u) return fail("LADSPA capabilities are wrong.");
	if (soundscaper_pro_plugin_open_vendor_window(instance, "fixture") != SOUNDSCAPER_PRO_UNSUPPORTED) {
		return fail("A LADSPA plug-in exposed a vendor window.");
	}

	size_t parameterCount = 0u;
	status = soundscaper_pro_plugin_describe_parameters(instance, nullptr, 0u, &parameterCount);
	if (status != SOUNDSCAPER_PRO_OK || parameterCount != capabilities.parameter_count) {
		return fail("The LADSPA parameter query failed.");
	}
	std::vector<soundscaper_pro_plugin_parameter> parameters(parameterCount);
	status = soundscaper_pro_plugin_describe_parameters(
		instance, parameters.data(), parameters.size(), &parameterCount);
	if (status != SOUNDSCAPER_PRO_OK || parameterCount != parameters.size()) {
		return fail("The LADSPA parameter descriptions failed.");
	}
	const auto *gain = named(parameters, "Gain");
	const auto *enabled = named(parameters, "Enabled");
	const auto *steps = named(parameters, "Steps");
	const auto *frequency = named(parameters, "Frequency");
	const double frequencyDefault = std::log(440.0 / 48.0) / std::log(4800.0 / 48.0);
	if (gain == nullptr || enabled == nullptr || steps == nullptr || frequency == nullptr
		|| !near(gain->default_value, 0.5) || gain->minimum_value != 0.0 || gain->maximum_value != 1.0
		|| enabled->flags != (SOUNDSCAPER_PRO_PARAMETER_BOOLEAN | SOUNDSCAPER_PRO_PARAMETER_AUTOMATABLE)
		|| !near(enabled->default_value, 1.0)
		|| (steps->flags & SOUNDSCAPER_PRO_PARAMETER_INTEGER) == 0u
		|| !near(steps->default_value, 0.5)
		|| !near(frequency->default_value, frequencyDefault)
		|| (frequency->flags & SOUNDSCAPER_PRO_PARAMETER_LOGARITHMIC) == 0u) {
		return fail("The LADSPA parameter metadata is wrong.");
	}

	const uint32_t gainIndex = indexOf(parameters, gain);
	const uint32_t stepsIndex = indexOf(parameters, steps);
	double currentGain = 0.0;
	if (soundscaper_pro_plugin_read_parameter(instance, gainIndex, &currentGain) != SOUNDSCAPER_PRO_OK
		|| !near(currentGain, gain->default_value)) return fail("LADSPA opened with the wrong normalized gain.");
	if (soundscaper_pro_plugin_write_parameter(instance, stepsIndex, 1.0) != SOUNDSCAPER_PRO_OK
		|| soundscaper_pro_plugin_process(instance, inputs, 2u, outputs, 2u, 4u) != SOUNDSCAPER_PRO_OK
		|| outputLeft[0] != 3.0f
		|| soundscaper_pro_plugin_write_parameter(instance, stepsIndex, steps->default_value) != SOUNDSCAPER_PRO_OK
		|| soundscaper_pro_plugin_process(instance, inputs, 2u, outputs, 2u, 4u) != SOUNDSCAPER_PRO_OK
		|| std::memcmp(outputLeft.data(), left.data(), sizeof(left)) != 0
		|| std::memcmp(outputRight.data(), right.data(), sizeof(right)) != 0) {
		return fail("LADSPA integer reset did not preserve the physical default.");
	}
	if (soundscaper_pro_plugin_write_parameter(instance, gainIndex, 0.25) != SOUNDSCAPER_PRO_OK) {
		return fail("The LADSPA gain write failed.");
	}
	if (soundscaper_pro_plugin_read_parameter(instance, gainIndex, &currentGain) != SOUNDSCAPER_PRO_OK
		|| !near(currentGain, 0.25)) return fail("The LADSPA gain read failed.");
	if (soundscaper_pro_plugin_write_parameter(instance, gainIndex,
		std::numeric_limits<double>::quiet_NaN()) != SOUNDSCAPER_PRO_FORMAT_REFUSED) {
		return fail("A non-finite LADSPA parameter write was accepted.");
	}

	status = soundscaper_pro_plugin_process(instance, inputs, 2u, outputs, 2u, 4u);
	if (status != SOUNDSCAPER_PRO_OK || !near(outputLeft[0], 0.5) || !near(outputRight[1], 0.5)) {
		return fail("The LADSPA process path ignored its gain.");
	}

	size_t stateLength = 0u;
	status = soundscaper_pro_plugin_save_state(instance, nullptr, 0u, &stateLength);
	if (status != SOUNDSCAPER_PRO_STATE_TOO_LARGE || stateLength <= sizeof(float) * parameters.size()) {
		return fail("The LADSPA host-owned state size was not reported.");
	}
	std::vector<uint8_t> state(stateLength);
	status = soundscaper_pro_plugin_save_state(instance, state.data(), state.size(), &stateLength);
	if (status != SOUNDSCAPER_PRO_OK) return fail("The LADSPA host-owned state was not saved.");
	auto maximumState = state;
	constexpr std::array<uint8_t, 4> normalizedMaximum{ 0x00u, 0x00u, 0x80u, 0x3fu };
	std::copy(normalizedMaximum.begin(), normalizedMaximum.end(), maximumState.begin() + 12u + gainIndex * sizeof(float));
	if (soundscaper_pro_plugin_load_state(instance, maximumState.data(), maximumState.size()) != SOUNDSCAPER_PRO_OK
		|| soundscaper_pro_plugin_process(instance, inputs, 2u, outputs, 2u, 4u) != SOUNDSCAPER_PRO_OK
		|| !near(outputLeft[0], 2.0) || !near(outputRight[1], 2.0)) {
		return fail("LADSPA changed the meaning of an archived maximum gain.");
	}
	if (soundscaper_pro_plugin_load_state(instance, state.data(), state.size()) != SOUNDSCAPER_PRO_OK
		|| soundscaper_pro_plugin_read_parameter(instance, gainIndex, &currentGain) != SOUNDSCAPER_PRO_OK
		|| !near(currentGain, 0.25)) return fail("The LADSPA host-owned state did not restore parameters.");

	const auto originalState = state;
	state.pop_back();
	if (soundscaper_pro_plugin_load_state(instance, state.data(), state.size()) != SOUNDSCAPER_PRO_STATE_REJECTED) {
		return fail("Truncated LADSPA state was accepted.");
	}
	state = originalState;
	state[0] ^= 0xffu;
	if (soundscaper_pro_plugin_load_state(instance, state.data(), state.size()) != SOUNDSCAPER_PRO_STATE_REJECTED) {
		return fail("Foreign LADSPA state was passed through to JUCE.");
	}
	state = originalState;
	const std::array<uint8_t, 4> quietNan{ 0x00u, 0x00u, 0xc0u, 0x7fu };
	std::copy(quietNan.begin(), quietNan.end(), state.begin() + 12);
	if (soundscaper_pro_plugin_load_state(instance, state.data(), state.size()) != SOUNDSCAPER_PRO_STATE_REJECTED) {
		return fail("Non-finite LADSPA state was accepted.");
	}
	if (soundscaper_pro_plugin_read_parameter(instance, gainIndex, &currentGain) != SOUNDSCAPER_PRO_OK
		|| !near(currentGain, 0.25)) return fail("Rejected LADSPA state mutated a parameter.");

	return 0;
}
