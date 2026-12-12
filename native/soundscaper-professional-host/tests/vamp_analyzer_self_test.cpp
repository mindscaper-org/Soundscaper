/* SPDX-License-Identifier: AGPL-3.0-only */

#include "vamp_analyzer_adapter.h"

#include <algorithm>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

namespace {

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
			&& std::all_of(feature.values.begin(), feature.values.end(), [sample](float value) { return value == sample; });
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
	return 0;
}
