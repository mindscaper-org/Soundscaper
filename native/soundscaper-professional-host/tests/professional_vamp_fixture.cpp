/* SPDX-License-Identifier: AGPL-3.0-only */

#include <vamp/vamp.h>

#include <algorithm>
#include <array>
#include <cstdint>
#include <new>

#if defined(_WIN32)
#define SOUNDSCAPER_VAMP_EXPORT extern "C"
#else
#define SOUNDSCAPER_VAMP_EXPORT extern "C" __attribute__((visibility("default")))
#endif

namespace {

constexpr unsigned int denseProgram = 2u;
constexpr unsigned int denseBins = 4096u;
constexpr unsigned int tailProgram = 3u;
constexpr unsigned int preRollProgram = 4u;
constexpr unsigned int denseLastBinProgram = 5u;
constexpr unsigned int labelledProgram = 6u;
constexpr unsigned int namedBinsProgram = 7u;
constexpr unsigned int maximumFixtureChannels = 64u;
constexpr unsigned int tailBlockFrames = 16u;
char sustainedLabel[] = "Sustained harmonic event on E\xe2\x99\xad" "4 with an upward pitch contour";
char shortLabel[] = "Quiet";

struct Instance {
	float gain = 1.0F;
	unsigned int program = 0u;
	unsigned int channels = 0u;
	unsigned int blockSize = 0u;
};

unsigned int featureBins(const Instance &instance)
{
	if (instance.program == denseProgram || instance.program == denseLastBinProgram) return denseBins;
	if (instance.program == namedBinsProgram) return instance.blockSize;
	return instance.program == tailProgram ? instance.channels * tailBlockFrames : 1u;
}

VampPluginHandle instantiate(const VampPluginDescriptor *, float)
{
	return new (std::nothrow) Instance();
}

void cleanup(VampPluginHandle handle) { delete static_cast<Instance *>(handle); }

int initialise(VampPluginHandle handle, unsigned int channels, unsigned int, unsigned int blockSize)
{
	auto *instance = static_cast<Instance *>(handle);
	if (instance == nullptr) return 0;
	if (instance->program == denseLastBinProgram && blockSize < 2u) return 0;
	if (instance->program == namedBinsProgram && blockSize > denseBins) return 0;
	if (instance->program == tailProgram) {
		if (channels == 0u || channels > maximumFixtureChannels || blockSize != tailBlockFrames) return 0;
	} else if (channels != 1u) {
		return 0;
	}
	instance->channels = channels;
	instance->blockSize = blockSize;
	return 1;
}

void reset(VampPluginHandle) {}

float getParameter(VampPluginHandle handle, int index)
{
	return handle != nullptr && index == 0 ? static_cast<Instance *>(handle)->gain : 0.0F;
}

void setParameter(VampPluginHandle handle, int index, float value)
{
	if (handle != nullptr && index == 0) static_cast<Instance *>(handle)->gain = value;
}

unsigned int currentProgram(VampPluginHandle handle) { return static_cast<Instance *>(handle)->program; }
void selectProgram(VampPluginHandle handle, unsigned int program)
{
	auto *instance = static_cast<Instance *>(handle);
	if (instance->program == program) return;
	instance->program = program;
	instance->gain = program == 1u ? 0.5F : 1.0F;
}
unsigned int preferredStep(VampPluginHandle) { return 2u; }
unsigned int preferredBlock(VampPluginHandle) { return 4u; }
unsigned int minimumChannels(VampPluginHandle) { return 1u; }
unsigned int maximumChannels(VampPluginHandle) { return maximumFixtureChannels; }
unsigned int outputCount(VampPluginHandle handle)
{
	return static_cast<Instance *>(handle)->program == preRollProgram ? 2u : 1u;
}

const char **namedBinLabels(bool overlong)
{
	static auto names = [] {
		constexpr std::array labels{ "Low", "Spectrum analysis band with a sustained peak label",
			"Harmonic band E\xe2\x99\xad" "4 with a rising peak" };
		std::array<const char *, denseBins> bins;
		for (std::size_t bin = 0u; bin < bins.size(); ++bin) bins[bin] = labels[bin % labels.size()];
		return bins;
	}();
	static const auto oversized = [] {
		std::array<char, 514u> text;
		text.fill('x'); text.back() = '\0';
		return text;
	}();
	static auto invalid = [] {
		auto bins = names;
		bins.back() = oversized.data();
		return bins;
	}();
	return overlong ? invalid.data() : names.data();
}

VampOutputDescriptor *outputDescriptor(VampPluginHandle handle, unsigned int index)
{
	const auto *instance = static_cast<Instance *>(handle);
	if (instance == nullptr || index >= outputCount(handle)) return nullptr;
	auto *value = new (std::nothrow) VampOutputDescriptor{};
	if (value == nullptr) return nullptr;
	value->identifier = index == 0u ? "amplitude" : "centered";
	value->name = index == 0u ? "Amplitude" : "Window-centered amplitude";
	value->description = "First sample amplitude";
	value->unit = "";
	value->hasFixedBinCount = 1;
	value->binCount = featureBins(*instance);
	if (instance->program == namedBinsProgram) value->binNames = namedBinLabels(instance->gain == 2.0F);
	value->hasKnownExtents = 1;
	value->minValue = -2.0F;
	value->maxValue = 2.0F;
	value->sampleType = index == 0u ? vampOneSamplePerStep : vampVariableSampleRate;
	value->hasDuration = index == 1u;
	return value;
}

void releaseOutputDescriptor(VampOutputDescriptor *value) { delete value; }

bool setFeature(VampFeatureList &list, const Instance &instance, const float *const *inputs,
	int sec, int nsec, bool centered = false)
{
	const auto bins = featureBins(instance);
	auto *unions = new (std::nothrow) VampFeatureUnion[2]{};
	auto *values = new (std::nothrow) float[bins];
	if (unions == nullptr || values == nullptr) {
		delete[] unions; delete[] values; return false;
	}
	if (instance.program == tailProgram && inputs != nullptr) {
		for (unsigned int channel = 0u; channel < instance.channels; ++channel) {
			std::copy_n(inputs[channel], tailBlockFrames, values + channel * tailBlockFrames);
		}
	} else {
		std::fill_n(values, bins, inputs == nullptr ? 0.0F : inputs[0][0] * instance.gain);
		if (instance.program == denseLastBinProgram && inputs != nullptr) {
			values[bins - 1u] = inputs[0][1] * instance.gain;
		}
	}
	unions[0].v1.hasTimestamp = 1;
	unions[0].v1.sec = sec;
	unions[0].v1.nsec = nsec;
	unions[0].v1.valueCount = bins;
	unions[0].v1.values = values;
	unions[0].v1.label = nullptr;
	if (instance.program == labelledProgram) {
		static auto overlong = [] {
			std::array<char, 4098u> label;
			label.fill('x');
			label.back() = '\0';
			return label;
		}();
		const float sample = inputs == nullptr ? 0.0F : inputs[0][0];
		unions[0].v1.label = sample > 0.75F ? overlong.data() : sample > 0.0F ? sustainedLabel : shortLabel;
	}
	unions[1].v2.hasDuration = centered;
	unions[1].v2.durationNsec = centered ? 125000000 : 0;
	list.featureCount = 1u;
	list.features = unions;
	return true;
}

void releaseFeatures(VampFeatureList *set)
{
	if (set == nullptr) return;
	for (unsigned int output = 0u; output < 2u; ++output) {
		for (unsigned int index = 0u; index < set[output].featureCount; ++index) {
			delete[] set[output].features[index].v1.values;
		}
		delete[] set[output].features;
	}
	delete[] set;
}

VampFeatureList *process(VampPluginHandle handle, const float *const *inputs, int sec, int nsec)
{
	const auto *instance = static_cast<Instance *>(handle);
	if (instance == nullptr) return nullptr;
	auto *set = new (std::nothrow) VampFeatureList[2]{};
	if (set == nullptr) return nullptr;
	if (setFeature(set[0], *instance, inputs, sec, nsec)) {
		if (instance->program != preRollProgram) return set;
		const auto centered = static_cast<std::int64_t>(sec) * 1000000000 + nsec - 1500000000;
		if (setFeature(set[1], *instance, inputs, static_cast<int>(centered / 1000000000),
			static_cast<int>(centered % 1000000000), true)) return set;
	}
	releaseFeatures(set);
	return nullptr;
}

VampFeatureList *remaining(VampPluginHandle handle)
{
	const auto *instance = static_cast<Instance *>(handle);
	if (instance != nullptr && (instance->program == denseProgram || instance->program == labelledProgram)) {
		return process(handle, nullptr, 0, 0);
	}
	return new (std::nothrow) VampFeatureList[2]{};
}

const char *valueNames[] = { "silent", "unity", nullptr };
const VampParameterDescriptor gain{
	"gain", "Gain", "Analysis gain", "", 0.0F, 2.0F, 1.0F, 1, 1.0F, valueNames,
};
const VampParameterDescriptor *parameters[] = { &gain };
const char *programs[] = { "Default", "Sensitive", "Dense", "Tail", "Pre-roll", "Dense Last Bin", "Labelled", "Named bins" };
const VampPluginDescriptor descriptor{
	VAMP_API_VERSION,
	"org.soundscaper.fixture.amplitude", "Soundscaper amplitude fixture",
	"Exact-library Vamp host fixture", "Soundscaper", 1, "AGPL-3.0-only",
	1u, parameters, static_cast<unsigned int>(std::size(programs)), programs, vampTimeDomain,
	instantiate, cleanup, initialise, reset, getParameter, setParameter,
	currentProgram, selectProgram, preferredStep, preferredBlock,
	minimumChannels, maximumChannels, outputCount, outputDescriptor,
	releaseOutputDescriptor, process, remaining, releaseFeatures,
};

} // namespace

SOUNDSCAPER_VAMP_EXPORT const VampPluginDescriptor *vampGetPluginDescriptor(
	unsigned int hostApiVersion, unsigned int index)
{
	return hostApiVersion >= VAMP_API_VERSION && index == 0u ? &descriptor : nullptr;
}
