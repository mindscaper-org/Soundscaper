/* SPDX-License-Identifier: AGPL-3.0-only */

#include "vamp_analyzer_adapter.h"
#include "vamp_analyzer_peer.h"

#include <cstdio>
#include <cstdlib>

namespace soundscaper::vamp {

Status ExactVampAnalyzer::scanExactLibrary(
	const std::filesystem::path &, double, std::vector<AnalyzerDescriptor> &, std::string &detail)
{
	std::fputs("Vamp fixture scan diagnostic\n", stdout);
	if (std::fflush(stdout) != 0) std::abort();
	detail = "Fixture scan was refused.";
	return Status::libraryUnreadable;
}

// This fixture accepts scan and close only. The peer links the whole adapter API.
struct ExactVampAnalyzer::Impl {};
ExactVampAnalyzer::~ExactVampAnalyzer() = default;

Status ExactVampAnalyzer::openExactLibrary(
	const std::filesystem::path &, const std::string &, double, std::unique_ptr<ExactVampAnalyzer> &, std::string &)
{
	std::abort();
}

const AnalyzerDescriptor &ExactVampAnalyzer::descriptor() const noexcept { std::abort(); }
Status ExactVampAnalyzer::configure(const Configuration &, std::vector<OutputDescriptor> &, std::string &) { std::abort(); }
Status ExactVampAnalyzer::processPcm(
	std::uint64_t, const float *const *, std::size_t, std::size_t, std::vector<Feature> &, std::string &)
{
	std::abort();
}
Status ExactVampAnalyzer::finish(std::vector<Feature> &, std::string &) { std::abort(); }
void ExactVampAnalyzer::cancel() noexcept { std::abort(); }

} // namespace soundscaper::vamp

int main() { return soundscaper::vamp::runVampAnalyzerPeer(); }
