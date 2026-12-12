/* SPDX-License-Identifier: AGPL-3.0-only */

#include "juce_audio_adapter.h"

#include <juce_audio_devices/juce_audio_devices.h>

#include <array>
#include <cstdio>
#include <semaphore>
#include <thread>

namespace {

class FixtureDevice final : public juce::AudioIODevice {
public:
	FixtureDevice() : juce::AudioIODevice("Offline fixture", "test") {}

	juce::StringArray getOutputChannelNames() override { return { "Fixture output" }; }
	juce::StringArray getInputChannelNames() override { return { "Fixture input" }; }
	juce::Array<double> getAvailableSampleRates() override { return { 48'000.0, 44'100.0 }; }
	juce::Array<int> getAvailableBufferSizes() override { return { 4, 8 }; }
	int getDefaultBufferSize() override { return 4; }
	juce::String open(const juce::BigInteger &, const juce::BigInteger &, double, int) override { return {}; }
	void close() override {}
	bool isOpen() override { return true; }
	void start(juce::AudioIODeviceCallback *listener) override
	{
		callback = listener;
		callback->audioDeviceAboutToStart(this);
		if (captureOnStart != nullptr) capture(*captureOnStart);
		if (captureStarted != nullptr) captureStarted->release();
	}
	void stop() override { if (callback != nullptr) callback->audioDeviceStopped(); }
	bool isPlaying() override { return callback != nullptr; }
	juce::String getLastError() override { return {}; }
	int getCurrentBufferSizeSamples() override { return periodFrames; }
	double getCurrentSampleRate() override { return sampleRate; }
	int getCurrentBitDepth() override { return 32; }
	juce::BigInteger getActiveOutputChannels() const override { return juce::BigInteger(1); }
	juce::BigInteger getActiveInputChannels() const override { return {}; }
	int getOutputLatencyInSamples() override { return 0; }
	int getInputLatencyInSamples() override { return 0; }

	std::array<float, 4> render()
	{
		std::array<float, 4> result = { -1, -1, -1, -1 };
		float *output[] = { result.data() };
		callback->audioDeviceIOCallbackWithContext(nullptr, 0, output, 1, 4, {});
		return result;
	}

	void capture(const std::array<float, 4> &samples)
	{
		const float *inputs[] = { samples.data() };
		callback->audioDeviceIOCallbackWithContext(inputs, 1, nullptr, 0, 4, {});
	}

	const std::array<float, 4> *captureOnStart = nullptr;
	std::binary_semaphore *captureStarted = nullptr;
	juce::AudioIODeviceCallback *callback = nullptr;
	double sampleRate = 48'000.0;
	int periodFrames = 4;
};

enum class Event { error, stop, rateChange, periodChange };

bool exercise(Event event)
{
	auto device = std::make_unique<FixtureDevice>();
	auto &fixture = *device;
	soundscaper_pro_audio_request request{};
	request.channel_count = 1u;
	request.period_frames = 4u;
	request.sample_rate = 48'000u;
	request.direction = 1u;
	const auto session = soundscaper::createJuceAudioSession(std::move(device), request, 4u, false);

	const std::array<float, 4> audible = { 0.125f, -0.5f, 0.75f, -0.25f };
	const std::array<float, 4> silence{};
	const float *const input[] = { audible.data() };
	const auto write = [&] { return session->write(input, 1u, 4u); };
	if (write() != SOUNDSCAPER_PRO_OK || fixture.render() != audible) return false;
	if (write() != SOUNDSCAPER_PRO_OK) return false;
	if (event == Event::error) {
		fixture.callback->audioDeviceError("device fault");
		return write() == SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE && fixture.render() == silence;
	}
	if (event == Event::stop) {
		fixture.callback->audioDeviceStopped();
		if (write() != SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE) return false;
	}
	if (event == Event::rateChange) fixture.sampleRate = 44'100.0;
	if (event == Event::periodChange) fixture.periodFrames = 8;
	fixture.callback->audioDeviceAboutToStart(&fixture);
	const auto rendered = fixture.render();
	return write() == SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE && rendered == silence;
}

bool captureTimeoutRetiresSession()
{
	constexpr std::array<float, 4> input = { 0.125f, -0.5f, 0.75f, -0.25f };
	constexpr std::array<float, 4> sentinel = { -1, -1, -1, -1 };
	soundscaper_pro_audio_request request{};
	request.channel_count = 1u;
	request.period_frames = 4u;
	request.sample_rate = 48'000u;
	request.direction = 0u;
	auto device = std::make_unique<FixtureDevice>();
	auto &fixture = *device;
	const auto session = soundscaper::createJuceAudioSession(std::move(device), request, 4u, false);
	auto captured = sentinel;
	float *planes[] = { captured.data() };
	if (session->read(planes, 1u, 4u) != SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE || captured != sentinel) return false;
	fixture.capture(input);
	const bool retired = session->read(planes, 1u, 4u) == SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE && captured == sentinel;

	auto replacement = std::make_unique<FixtureDevice>();
	replacement->captureOnStart = &input;
	const auto fresh = soundscaper::createJuceAudioSession(std::move(replacement), request, 4u, false);
	const bool recovered = fresh->read(planes, 1u, 4u) == SOUNDSCAPER_PRO_OK && captured == input;
	return retired && recovered;
}

bool capturesConsecutiveCallbacks()
{
	std::binary_semaphore captureStarted{0};
	auto device = std::make_unique<FixtureDevice>();
	auto &fixture = *device;
	fixture.captureStarted = &captureStarted;
	soundscaper_pro_audio_request request{};
	request.channel_count = 1u;
	request.period_frames = 6u;
	request.sample_rate = 48'000u;
	request.direction = 0u;
	const auto session = soundscaper::createJuceAudioSession(std::move(device), request, 4u, true);
	std::jthread driver([&] {
		captureStarted.acquire();
		fixture.capture({ 1, 2, 3, 4 });
		fixture.capture({ 5, 6, 7, 8 });
		fixture.capture({ 9, 10, 11, 12 });
	});
	std::array<float, 6> first{};
	std::array<float, 6> second{};
	float *firstPlane[] = { first.data() };
	float *secondPlane[] = { second.data() };
	const auto firstStatus = session->read(firstPlane, 1u, 6u);
	driver.join();
	return firstStatus == SOUNDSCAPER_PRO_OK
		&& session->read(secondPlane, 1u, 6u) == SOUNDSCAPER_PRO_OK
		&& first == std::array<float, 6>{ 1, 2, 3, 4, 5, 6 }
		&& second == std::array<float, 6>{ 7, 8, 9, 10, 11, 12 };
}

} // namespace

int main()
{
	const bool error = exercise(Event::error);
	const bool stop = exercise(Event::stop);
	const bool rateChange = exercise(Event::rateChange);
	const bool periodChange = exercise(Event::periodChange);
	const bool captureTimeout = captureTimeoutRetiresSession();
	const bool captureCallbacks = capturesConsecutiveCallbacks();
	if (error && stop && rateChange && periodChange && captureTimeout && captureCallbacks) return 0;
	std::fprintf(stderr,
		"JUCE session checks: error=%d stop=%d rate change=%d period change=%d capture timeout=%d capture callbacks=%d\n",
		error, stop, rateChange, periodChange, captureTimeout, captureCallbacks);
	return 1;
}
