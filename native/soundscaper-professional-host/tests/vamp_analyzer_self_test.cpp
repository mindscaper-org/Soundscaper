/* SPDX-License-Identifier: AGPL-3.0-only */

#include "vamp_analyzer_adapter.h"

#include <algorithm>
#include <array>
#include <bit>
#include <filesystem>
#include <limits>
#include <memory>
#include <string>
#include <vector>

namespace {

bool roundsWindowTimestamps(const std::filesystem::path &path, uint32_t rate, std::size_t step,
	const std::array<soundscaper::vamp::Time, 3u> &expected)
{
	using namespace soundscaper::vamp;
	std::string detail;
	std::unique_ptr<ExactVampAnalyzer> analyzer;
	std::vector<OutputDescriptor> outputs;
	const Configuration configuration{
		.sampleRate = static_cast<double>(rate), .channelCount = 1u, .stepSize = step,
		.blockSize = step + 1u, .frameCount = step * 2u + 1u, .parameters = {}, .program = "Default",
	};
	if (ExactVampAnalyzer::openExactLibrary(path, "org.soundscaper.fixture.amplitude", rate, analyzer, detail)
		!= Status::ok || analyzer->configure(configuration, outputs, detail) != Status::ok) return false;
	const std::vector<float> pcm(step + 1u, 0.25F);
	const float *const planes[]{pcm.data()};
	std::vector<Feature> features;
	const auto matches = [&](const Time &time) {
		return features.size() == 1u && features[0].timestamp && features[0].values == std::vector{0.25F}
			&& features[0].timestamp->seconds == time.seconds
			&& features[0].timestamp->nanoseconds == time.nanoseconds;
	};
	return analyzer->processPcm(0u, planes, 1u, step + 1u, features, detail) == Status::ok && matches(expected[0])
		&& analyzer->processPcm(step + 1u, planes, 1u, step, features, detail) == Status::ok && matches(expected[1])
		&& analyzer->finish(features, detail) == Status::ok && matches(expected[2]);
}

bool preservesPcmAfterRejectedChunk(const std::filesystem::path &path)
{
	using namespace soundscaper::vamp;
	constexpr std::size_t channelCount = 2u;
	constexpr std::size_t blockSize = 16u;
	constexpr std::size_t firstChunk = blockSize / 2u;
	constexpr std::size_t frames = blockSize * 2u;
	std::array<std::array<float, frames>, channelCount> pcm{};
	for (std::size_t frame = 0u; frame < frames; ++frame) {
		pcm[0][frame] = -static_cast<float>(frame) / 64.0F;
		pcm[1][frame] = (static_cast<float>(frame) + 1.0F) / 64.0F;
	}
	std::array<float, firstChunk> rejectedLeft;
	rejectedLeft.fill(0.875F);
	std::array<float, firstChunk> rejectedRight{};
	rejectedRight[1] = std::numeric_limits<float>::quiet_NaN();
	const float *const nonfinitePlane[] = { rejectedLeft.data(), rejectedRight.data() };
	const float *const missingPlane[] = { rejectedLeft.data(), nullptr };
	Configuration configuration;
	configuration.sampleRate = 48000.0;
	configuration.channelCount = channelCount;
	configuration.stepSize = blockSize;
	configuration.blockSize = blockSize;
	configuration.frameCount = frames;
	configuration.program = "Tail";
	const auto exercise = [&](const float *const *rejected) {
		std::string detail;
		std::unique_ptr<ExactVampAnalyzer> analyzer;
		std::vector<OutputDescriptor> outputs;
		std::vector<Feature> features;
		if (ExactVampAnalyzer::openExactLibrary(path, "org.soundscaper.fixture.amplitude",
			configuration.sampleRate, analyzer, detail) != Status::ok
			|| analyzer->configure(configuration, outputs, detail) != Status::ok
			|| outputs.size() != 1u || outputs[0].binCount != channelCount * blockSize) return false;
		const auto process = [&](std::size_t start, std::size_t count) {
			const float *const planes[] = { pcm[0].data() + start, pcm[1].data() + start };
			return analyzer->processPcm(start, planes, channelCount, count, features, detail);
		};
		if (process(0u, firstChunk) != Status::ok || !features.empty()) return false;
		if (rejected != nullptr && (analyzer->processPcm(firstChunk, rejected, channelCount, firstChunk, features, detail)
			!= Status::invalidArgument || !features.empty())) return false;
		for (std::size_t start = 0u; start < frames; start += blockSize) {
			const std::size_t offset = start == 0u ? firstChunk : start;
			if (process(offset, start + blockSize - offset) != Status::ok || features.size() != 1u) return false;
			const auto &feature = features.front();
			if (!feature.timestamp.has_value() || feature.timestamp->seconds != 0
				|| feature.timestamp->nanoseconds != (start == 0u ? 0 : 333333)
				|| feature.outputId != "amplitude" || feature.values.size() != channelCount * blockSize) return false;
			for (std::size_t channel = 0u; channel < channelCount; ++channel) {
				for (std::size_t frame = 0u; frame < blockSize; ++frame) {
					if (std::bit_cast<std::uint32_t>(feature.values[channel * blockSize + frame])
						!= std::bit_cast<std::uint32_t>(pcm[channel][start + frame])) return false;
				}
			}
		}
		return analyzer->finish(features, detail) == Status::ok && features.empty();
	};
	return exercise(nullptr) && exercise(nonfinitePlane) && exercise(missingPlane);
}

template <std::size_t channelCount>
bool preservesPcmWindows(const std::filesystem::path &path)
{
	using namespace soundscaper::vamp;
	constexpr std::size_t frames = 29u;
	constexpr std::size_t blockSize = 16u;
	constexpr std::size_t stepSize = 4u;
	constexpr std::size_t firstChunk = 11u;
	constexpr std::size_t firstPaddedFrame = 16u;
	std::array<std::array<float, frames>, channelCount> pcm{};
	for (std::size_t channel = 0u; channel < channelCount; ++channel) {
		for (std::size_t frame = 0u; frame < frames; ++frame) {
			const float sample = static_cast<float>(channel * frames + frame + 1u) / 2048.0F;
			pcm[channel][frame] = channel % 2u == 0u ? sample : -sample;
		}
	}
	pcm[0][firstPaddedFrame] = -0.0F;
	pcm.back()[firstPaddedFrame] = -0.0F;
	std::string detail;
	std::unique_ptr<ExactVampAnalyzer> analyzer;
	Configuration configuration;
	configuration.sampleRate = 8000.0;
	configuration.channelCount = channelCount;
	configuration.stepSize = stepSize;
	configuration.blockSize = blockSize;
	configuration.frameCount = frames;
	configuration.program = "Tail";
	std::vector<OutputDescriptor> outputs;
	if (ExactVampAnalyzer::openExactLibrary(path, "org.soundscaper.fixture.amplitude",
		configuration.sampleRate, analyzer, detail) != Status::ok
		|| analyzer->configure(configuration, outputs, detail) != Status::ok
		|| outputs.size() != 1u || outputs[0].binCount != channelCount * blockSize) return false;
	std::vector<Feature> features;
	const auto process = [&](std::size_t start, std::size_t count) {
		std::array<const float *, channelCount> planes;
		for (std::size_t channel = 0u; channel < channelCount; ++channel) planes[channel] = pcm[channel].data() + start;
		return analyzer->processPcm(start, planes.data(), channelCount, count, features, detail);
	};
	const auto matchesWindows = [&](std::size_t firstFrame) {
		for (std::size_t window = 0u; window < features.size(); ++window) {
			const auto &feature = features[window];
			const std::size_t startFrame = firstFrame + window * stepSize;
			if (!feature.timestamp.has_value() || feature.timestamp->seconds != 0
				|| feature.timestamp->nanoseconds != static_cast<std::int32_t>(startFrame * 125000u)
				|| feature.outputId != "amplitude" || feature.values.size() != channelCount * blockSize) return false;
			for (std::size_t channel = 0u; channel < channelCount; ++channel) {
				for (std::size_t offset = 0u; offset < blockSize; ++offset) {
					const std::size_t frame = startFrame + offset;
					const float expected = frame < frames ? pcm[channel][frame] : 0.0F;
					if (std::bit_cast<std::uint32_t>(feature.values[channel * blockSize + offset])
						!= std::bit_cast<std::uint32_t>(expected)) return false;
				}
			}
		}
		return true;
	};
	return process(0u, firstChunk) == Status::ok && features.empty()
		&& process(firstChunk, frames - firstChunk) == Status::ok
		&& features.size() == firstPaddedFrame / stepSize && matchesWindows(0u)
		&& analyzer->finish(features, detail) == Status::ok
		&& features.size() == (frames - firstPaddedFrame + stepSize - 1u) / stepSize && matchesWindows(firstPaddedFrame)
		&& analyzer->finish(features, detail) == Status::invalidArgument && features.empty();
}

bool preservesDenseFeatureBudgets(const std::filesystem::path &path)
{
	using namespace soundscaper::vamp;
	constexpr std::size_t bins = 4096u;
	constexpr std::size_t windowsPerBatch = 1048576u / bins;
	constexpr std::size_t framesPerWindow = 8u;
	constexpr std::size_t framesPerBatch = windowsPerBatch * framesPerWindow;
	Configuration configuration;
	configuration.sampleRate = 8000.0;
	configuration.channelCount = 1u;
	configuration.stepSize = framesPerWindow;
	configuration.program = "Dense";
	std::string detail;
	std::unique_ptr<ExactVampAnalyzer> analyzer;
	std::vector<OutputDescriptor> outputs;
	std::vector<Feature> features;
	std::vector<float> pcm(2u * framesPerBatch);
	for (std::size_t frame = 0u; frame < pcm.size(); ++frame) {
		pcm[frame] = (static_cast<float>(frame) + 1.0F) / 8192.0F;
	}
	pcm[0] = -0.0F;
	pcm[framesPerWindow] = std::numeric_limits<float>::denorm_min();
	const auto configure = [&](std::size_t frames, std::size_t block) {
		configuration.frameCount = frames;
		configuration.blockSize = block;
		return ExactVampAnalyzer::openExactLibrary(path, "org.soundscaper.fixture.amplitude",
			configuration.sampleRate, analyzer, detail) == Status::ok
			&& analyzer->configure(configuration, outputs, detail) == Status::ok
			&& outputs.size() == 1u && outputs[0].binCount == bins;
	};
	const auto process = [&](std::size_t start, std::size_t frames) {
		const float *const planes[] = { pcm.data() + start };
		return analyzer->processPcm(start, planes, 1u, frames, features, detail);
	};
	const auto matchesFeature = [](const Feature &feature, float sample, std::size_t milliseconds) {
		return feature.outputId == "amplitude" && feature.timestamp.has_value()
			&& feature.timestamp->seconds == static_cast<std::int64_t>(milliseconds / 1000u)
			&& feature.timestamp->nanoseconds == static_cast<std::int32_t>((milliseconds % 1000u) * 1000000u)
			&& feature.values.size() == bins
			&& std::all_of(feature.values.begin(), feature.values.end(), [sample](float value) {
				return std::bit_cast<std::uint32_t>(value) == std::bit_cast<std::uint32_t>(sample);
			});
	};
	const auto matchesWindows = [&](std::size_t startFrame, std::size_t windows) {
		if (features.size() < windows) return false;
		for (std::size_t window = 0u; window < windows; ++window) {
			const std::size_t frame = startFrame + window * framesPerWindow;
			if (!matchesFeature(features[window], pcm[frame], frame / framesPerWindow)) return false;
		}
		return true;
	};
	if (!configure(pcm.size(), framesPerWindow)) return false;
	for (std::size_t start = 0u; start < pcm.size(); start += framesPerBatch) {
		if (process(start, framesPerBatch) != Status::ok
			|| features.size() != windowsPerBatch || !matchesWindows(start, windowsPerBatch)) return false;
	}
	if (analyzer->finish(features, detail) != Status::ok
		|| features.size() != 1u || !matchesFeature(features.front(), 0.0F, 0u)) return false;
	if (!configure(framesPerBatch + framesPerWindow, framesPerWindow)
		|| process(0u, framesPerBatch + framesPerWindow) != Status::limitExceeded
		|| features.size() != windowsPerBatch || !matchesWindows(0u, windowsPerBatch)) return false;
	const float retainedSample = pcm[framesPerBatch];
	pcm[framesPerBatch] = -0.75F;
	if (analyzer->finish(features, detail) != Status::ok || features.size() != 2u
		|| !matchesFeature(features.front(), retainedSample, framesPerBatch / framesPerWindow)
		|| !matchesFeature(features.back(), 0.0F, 0u)) return false;
	constexpr std::size_t oneWindowShort = framesPerBatch - framesPerWindow;
	if (!configure(oneWindowShort, framesPerBatch)
		|| process(0u, oneWindowShort) != Status::ok || !features.empty()
		|| analyzer->finish(features, detail) != Status::ok
		|| features.size() != windowsPerBatch || !matchesWindows(0u, windowsPerBatch - 1u)
		|| !matchesFeature(features.back(), 0.0F, 0u)) return false;
	return configure(framesPerBatch, framesPerBatch + framesPerWindow)
		&& process(0u, framesPerBatch) == Status::ok && features.empty()
		&& analyzer->finish(features, detail) == Status::limitExceeded
		&& features.size() == windowsPerBatch && matchesWindows(0u, windowsPerBatch);
}

bool rejectsNonFiniteFeature(const std::filesystem::path &path, bool dense)
{
	using namespace soundscaper::vamp;
	std::array<float, 8u> pcm{
		-0.0F, 0.0F, std::numeric_limits<float>::denorm_min(), 0.0F,
		std::numeric_limits<float>::max(), 0.0F, 0.125F, 0.0F,
	};
	if (dense) std::swap(pcm[4], pcm[5]);
	Configuration configuration;
	configuration.sampleRate = 8000.0;
	configuration.channelCount = 1u;
	configuration.stepSize = 2u;
	configuration.blockSize = 2u;
	configuration.frameCount = pcm.size();
	configuration.program = dense ? "Dense Last Bin" : "Default";
	configuration.parameters.emplace_back("gain", 2.0F);
	std::string detail;
	std::unique_ptr<ExactVampAnalyzer> analyzer;
	std::vector<OutputDescriptor> outputs;
	std::vector<Feature> features;
	const float *const planes[] = { pcm.data() };
	const std::size_t bins = dense ? 4096u : 1u;
	return ExactVampAnalyzer::openExactLibrary(path, "org.soundscaper.fixture.amplitude",
		configuration.sampleRate, analyzer, detail) == Status::ok
		&& analyzer->configure(configuration, outputs, detail) == Status::ok
		&& analyzer->processPcm(0u, planes, 1u, pcm.size(), features, detail) == Status::limitExceeded
		&& detail == "The Vamp analyzer returned a non-finite feature value."
		&& features.size() == 2u && features[0].values.size() == bins && features[1].values.size() == bins
		&& std::bit_cast<std::uint32_t>(features[0].values[0]) == std::bit_cast<std::uint32_t>(pcm[0])
		&& std::bit_cast<std::uint32_t>(features[1].values[0]) == std::bit_cast<std::uint32_t>(pcm[2] * 2.0F);
}

bool normalizesPreRollTimestamps(const std::filesystem::path &path)
{
	using namespace soundscaper::vamp;
	constexpr std::array<Time, 5u> centeredTimes{{
		{ -2, 500000000 }, { -1, 0 }, { -1, 500000000 }, { 0, 0 }, { 0, 500000000 },
	}};
	Configuration configuration;
	configuration.sampleRate = 8000.0;
	configuration.channelCount = 1u;
	configuration.stepSize = 4000u;
	configuration.blockSize = 4000u;
	configuration.frameCount = configuration.stepSize * centeredTimes.size();
	configuration.program = "Pre-roll";
	std::vector<float> pcm(configuration.frameCount, 0.25F);
	const float *const planes[] = { pcm.data() };
	std::string detail;
	std::unique_ptr<ExactVampAnalyzer> analyzer;
	std::vector<OutputDescriptor> outputs;
	std::vector<Feature> features;
	if (ExactVampAnalyzer::openExactLibrary(path, "org.soundscaper.fixture.amplitude",
		configuration.sampleRate, analyzer, detail) != Status::ok
		|| analyzer->configure(configuration, outputs, detail) != Status::ok
		|| outputs.size() != 2u || outputs[0].identifier != "amplitude" || outputs[1].identifier != "centered"
		|| analyzer->processPcm(0u, planes, 1u, pcm.size(), features, detail) != Status::ok
		|| features.size() != 2u * centeredTimes.size()) return false;
	for (std::size_t index = 0u; index < centeredTimes.size(); ++index) {
		const auto &amplitude = features[2u * index];
		const auto &centered = features[2u * index + 1u];
		if (amplitude.outputId != "amplitude" || !amplitude.timestamp || amplitude.duration
			|| amplitude.timestamp->seconds != static_cast<std::int64_t>(index / 2u)
			|| amplitude.timestamp->nanoseconds != (index % 2u == 0u ? 0 : 500000000)
			|| centered.outputId != "centered" || !centered.timestamp || !centered.duration
			|| centered.timestamp->seconds != centeredTimes[index].seconds
			|| centered.timestamp->nanoseconds != centeredTimes[index].nanoseconds
			|| centered.duration->seconds != 0 || centered.duration->nanoseconds != 125000000
			|| amplitude.values.size() != 1u || amplitude.values[0] != 0.25F
			|| centered.values != amplitude.values) return false;
	}
	return analyzer->finish(features, detail) == Status::ok && features.empty();
}

bool preservesProgramAfterRejectedConfiguration(const std::filesystem::path &path)
{
	using namespace soundscaper::vamp;
	constexpr std::array pcm{0.25F, 0.5F, -0.75F, 0.0F, -0.0F, 0.75F, -0.5F, 0.25F};
	const float *const planes[]{pcm.data()};
	for (const auto *invalid : {"gain", "stale-control"}) {
		std::unique_ptr<ExactVampAnalyzer> analyzer;
		std::string detail;
		Configuration configuration;
		configuration.sampleRate = 48000.0;
		configuration.channelCount = 1u;
		configuration.stepSize = 4u;
		configuration.blockSize = 4u;
		configuration.frameCount = pcm.size();
		configuration.program = "Sensitive";
		configuration.parameters = {{"gain", 2.0F}, {invalid, 1.0F}};
		std::vector<OutputDescriptor> outputs;
		if (ExactVampAnalyzer::openExactLibrary(path, "org.soundscaper.fixture.amplitude",
			configuration.sampleRate, analyzer, detail) != Status::ok
			|| analyzer->configure(configuration, outputs, detail) != Status::configurationRefused
			|| !outputs.empty()) return false;
		configuration.parameters.clear();
		std::vector<Feature> features;
		if (analyzer->configure(configuration, outputs, detail) != Status::ok || outputs.size() != 1u
			|| analyzer->processPcm(0u, planes, 1u, pcm.size(), features, detail) != Status::ok
			|| features.size() != 2u || features[0].values != std::vector<float>{0.125F}
			|| features[1].values.size() != 1u
			|| std::bit_cast<std::uint32_t>(features[1].values[0]) != std::bit_cast<std::uint32_t>(-0.0F)
			|| analyzer->finish(features, detail) != Status::ok || !features.empty()) return false;
	}
	return true;
}

bool preservesFeatureLabels(const std::filesystem::path &path)
{
	using namespace soundscaper::vamp;
	constexpr char sustained[] = "Sustained harmonic event on E\xe2\x99\xad" "4 with an upward pitch contour";
	std::array pcm{0.25F, 0.125F, -0.0F, -0.125F, 0.5F};
	const float *const planes[]{pcm.data()};
	Configuration configuration;
	configuration.sampleRate = 48000.0;
	configuration.channelCount = 1u;
	configuration.stepSize = 2u;
	configuration.blockSize = 2u;
	configuration.frameCount = pcm.size();
	configuration.program = "Labelled";
	std::string detail;
	std::unique_ptr<ExactVampAnalyzer> analyzer;
	std::vector<OutputDescriptor> outputs;
	std::vector<Feature> features;
	const auto open = [&] {
		return ExactVampAnalyzer::openExactLibrary(path, "org.soundscaper.fixture.amplitude",
			configuration.sampleRate, analyzer, detail) == Status::ok
			&& analyzer->configure(configuration, outputs, detail) == Status::ok;
	};
	const auto process = [&] { return analyzer->processPcm(0u, planes, 1u, pcm.size(), features, detail); };
	if (!open() || process() != Status::ok || features.size() != 2u
		|| features[0].label != sustained || features[1].label != "Quiet"
		|| features[0].values != std::vector<float>{0.25F} || features[1].values.size() != 1u
		|| std::bit_cast<std::uint32_t>(features[1].values[0]) != std::bit_cast<std::uint32_t>(-0.0F)
		|| !features[1].timestamp || features[1].timestamp->seconds != 0
		|| features[1].timestamp->nanoseconds != 41667) return false;
	if (analyzer->finish(features, detail) != Status::ok || features.size() != 2u
		|| features[0].label != sustained || features[1].label != "Quiet"
		|| features[0].values != std::vector<float>{0.5F} || features[1].values != std::vector<float>{0.0F}
		|| !features[0].timestamp || features[0].timestamp->seconds != 0
		|| features[0].timestamp->nanoseconds != 83333) return false;
	pcm[2] = 0.875F;
	return open() && process() == Status::limitExceeded
		&& detail == "The Vamp analyzer feature batch exceeds its limits."
		&& features.size() == 1u && features[0].label == sustained;
}

bool preservesNamedBinMetadata(const std::filesystem::path &path)
{
	using namespace soundscaper::vamp;
	constexpr std::size_t bins = 4096u;
	constexpr std::array labels{ "Low", "Spectrum analysis band with a sustained peak label",
		"Harmonic band E\xe2\x99\xad" "4 with a rising peak" };
	Configuration configuration;
	configuration.sampleRate = 48000.0;
	configuration.channelCount = 1u;
	configuration.stepSize = configuration.blockSize = configuration.frameCount = bins;
	configuration.program = "Named bins";
	std::string detail;
	std::unique_ptr<ExactVampAnalyzer> analyzer;
	std::vector<OutputDescriptor> outputs;
	const auto open = [&] {
		return ExactVampAnalyzer::openExactLibrary(path, "org.soundscaper.fixture.amplitude",
			configuration.sampleRate, analyzer, detail) == Status::ok;
	};
	if (!open() || analyzer->configure(configuration, outputs, detail) != Status::ok || outputs.size() != 1u
		|| outputs[0].binCount != bins || outputs[0].binNames.size() != bins) return false;
	for (std::size_t bin = 0u; bin < bins; ++bin) {
		if (outputs[0].binNames[bin] != labels[bin % labels.size()]) return false;
	}
	outputs.clear();
	std::array<float, bins> pcm{};
	pcm[0] = -0.0f;
	const float *const planes[] = { pcm.data() };
	std::vector<Feature> features;
	if (analyzer->processPcm(0u, planes, 1u, pcm.size(), features, detail) != Status::ok
		|| features.size() != 1u || features[0].outputId != "amplitude" || features[0].values.size() != bins
		|| !std::all_of(features[0].values.begin(), features[0].values.end(), [](float value) {
			return std::bit_cast<std::uint32_t>(value) == std::bit_cast<std::uint32_t>(-0.0f);
		}) || analyzer->finish(features, detail) != Status::ok || !features.empty()) return false;
	configuration.parameters.emplace_back("gain", 2.0F);
	return open() && analyzer->configure(configuration, outputs, detail) == Status::libraryMalformed && outputs.empty();
}

} // namespace

int main(int argc, char **argv)
{
	using namespace soundscaper::vamp;
	if (argc != 2) return 1;
	const std::string rawPath(argv[1]);
	const auto path = std::filesystem::weakly_canonical(std::filesystem::path(std::u8string(
		reinterpret_cast<const char8_t *>(rawPath.data()),
		reinterpret_cast<const char8_t *>(rawPath.data() + rawPath.size()))));
	std::string detail;
	std::vector<AnalyzerDescriptor> descriptors;
	if (ExactVampAnalyzer::scanExactLibrary(path, 48000.0, descriptors, detail) != Status::ok
		|| descriptors.size() != 1u
		|| descriptors[0].identifier != "org.soundscaper.fixture.amplitude"
		|| descriptors[0].parameters.size() != 1u || descriptors[0].outputs.size() != 1u) return 2;
	std::unique_ptr<ExactVampAnalyzer> analyzer;
	if (ExactVampAnalyzer::openExactLibrary(path, descriptors[0].identifier, 48000.0,
		analyzer, detail) != Status::ok || analyzer == nullptr) return 3;
	Configuration configuration;
	configuration.sampleRate = 48000.0;
	configuration.channelCount = 1u;
	configuration.stepSize = 2u;
	configuration.blockSize = 4u;
	configuration.frameCount = 4u;
	configuration.parameters.emplace_back("gain", 1.0F);
	configuration.program = "Default";
	std::vector<OutputDescriptor> outputs;
	if (analyzer->configure(configuration, outputs, detail) != Status::ok
		|| outputs.size() != 1u || outputs[0].identifier != "amplitude") return 4;
	const std::vector<float> pcm{0.25F, 0.5F, 0.75F, 1.0F};
	const float *planes[] = { pcm.data() };
	std::vector<Feature> features;
	if (analyzer->processPcm(0u, planes, 1u, pcm.size(), features, detail) != Status::ok
		|| features.size() != 1u || features[0].values.size() != 1u
		|| features[0].values[0] != 0.25F) return 5;
	if (analyzer->finish(features, detail) != Status::ok || features.empty()) return 6;
	analyzer->cancel();
	for (const bool overrideProgram : { false, true }) {
		if (ExactVampAnalyzer::openExactLibrary(path, descriptors[0].identifier, 48000.0,
			analyzer, detail) != Status::ok) return 7;
		configuration.program = "Sensitive";
		configuration.parameters.clear();
		if (overrideProgram) configuration.parameters.emplace_back("gain", 1.0F);
		if (analyzer->configure(configuration, outputs, detail) != Status::ok) return 8;
		if (analyzer->processPcm(0u, planes, 1u, pcm.size(), features, detail) != Status::ok
			|| features.size() != 1u || features[0].values.size() != 1u
			|| features[0].values[0] != (overrideProgram ? 0.25F : 0.125F)) return 9;
		analyzer->cancel();
	}
	if (ExactVampAnalyzer::openExactLibrary(path, descriptors[0].identifier, 48000.0,
		analyzer, detail) != Status::ok) return 10;
	configuration.program = "Default";
	configuration.parameters = { { "gain", 1.0F } };
	configuration.stepSize = 512u;
	configuration.blockSize = 1024u;
	configuration.frameCount = 131072u;
	if (analyzer->configure(configuration, outputs, detail) != Status::ok) return 11;
	std::vector<float> streamed(configuration.frameCount);
	for (std::size_t frame = 0u; frame < streamed.size(); ++frame) {
		streamed[frame] = static_cast<float>(frame) / 262144.0F;
	}
	std::size_t window = 0u;
	for (std::size_t start = 0u; start < streamed.size(); start += 65536u) {
		const float *chunk[] = { streamed.data() + start };
		if (analyzer->processPcm(start, chunk, 1u, 65536u, features, detail) != Status::ok
			|| features.size() != (start == 0u ? 127u : 128u)) return 12;
		for (const auto &feature : features) {
			if (feature.values.size() != 1u || feature.values[0] != streamed[window * 512u]) return 13;
			++window;
		}
	}
	if (window != 255u || analyzer->finish(features, detail) != Status::ok
		|| features.empty() || features[0].values[0] != streamed[window * 512u]) return 14;
	if (!preservesDenseFeatureBudgets(path)) return 15;
	if (!preservesPcmWindows<2u>(path)) return 16;
	if (!preservesPcmAfterRejectedChunk(path)) return 17;
	if (!preservesPcmWindows<64u>(path)) return 18;
	if (!rejectsNonFiniteFeature(path, false)) return 19;
	if (!normalizesPreRollTimestamps(path)) return 20;
	if (!rejectsNonFiniteFeature(path, true)) return 21;
	if (!preservesProgramAfterRejectedConfiguration(path)) return 22;
	if (!preservesFeatureLabels(path)) return 23;
	if (!preservesNamedBinMetadata(path)) return 24;
	if (!roundsWindowTimestamps(path, 8192u, 8u, {{{0, 0}, {0, 976563}, {0, 1953125}}})) return 25;
	if (!roundsWindowTimestamps(path, 44101u, 44100u, {{{0, 0}, {0, 999977325}, {1, 999954650}}})) return 26;
	return 0;
}
