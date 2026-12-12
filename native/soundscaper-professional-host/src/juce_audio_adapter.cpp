/* SPDX-License-Identifier: AGPL-3.0-only */

#include "juce_audio_adapter.h"
#include "audio_frame_ring.h"
#include "wasapi_channel_inventory.h"

#include <juce_audio_devices/juce_audio_devices.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstring>
#include <mutex>
#include <sstream>

#if JUCE_MAC
#include <dispatch/dispatch.h>
#include <new>
#else
#include <semaphore>
#endif

namespace soundscaper {
namespace {

#if JUCE_MAC
// libc++'s timed semaphore polls. Dispatch wakes the capture reader immediately.
class CaptureSemaphore {
public:
	explicit CaptureSemaphore(long count) : semaphore(dispatch_semaphore_create(count))
	{
		if (semaphore == nullptr) throw std::bad_alloc();
	}

	~CaptureSemaphore() { dispatch_release(semaphore); }
	CaptureSemaphore(const CaptureSemaphore &) = delete;
	CaptureSemaphore &operator=(const CaptureSemaphore &) = delete;

	bool try_acquire_until(std::chrono::steady_clock::time_point deadline)
	{
		const auto remaining = std::chrono::duration_cast<std::chrono::nanoseconds>(
			deadline - std::chrono::steady_clock::now());
		const auto delay = std::max(remaining, std::chrono::nanoseconds::zero());
		return dispatch_semaphore_wait(semaphore, dispatch_time(DISPATCH_TIME_NOW, delay.count())) == 0;
	}

	void release() { dispatch_semaphore_signal(semaphore); }

private:
	dispatch_semaphore_t semaphore;
};
#else
using CaptureSemaphore = std::binary_semaphore;
#endif

void text(char *destination, const std::string &value)
{
	const size_t length = std::min(value.size(), static_cast<size_t>(SOUNDSCAPER_PRO_MAX_TEXT - 1u));
	std::memcpy(destination, value.data(), length);
	destination[length] = '\0';
}

class Session final : public JuceAudioSession, private juce::AudioIODeviceCallback {
public:
	Session(std::unique_ptr<juce::AudioIODevice> opened,
		const soundscaper_pro_audio_request &request, uint32_t callbackFrames, bool useSharedWasapi, bool useAsio, uint32_t startFrames)
		: device(std::move(opened)), channelCount(request.channel_count), frameCount(request.period_frames),
		deviceFrames(callbackFrames), sampleRate(request.sample_rate), sharedWasapi(useSharedWasapi), asio(useAsio),
		playbackStartFrames(startFrames),
		captureEnabled(request.direction == 0u || request.direction == 2u),
		playbackEnabled(request.direction == 1u || request.direction == 2u),
		input(captureEnabled ? channelCount : 0u, queueFrames()),
		output(playbackEnabled ? channelCount : 0u, queueFrames()) {}

	~Session() override
	{
		device->stop();
		device->close();
	}

	soundscaper_pro_status read(float **planes, uint32_t channels, uint32_t frames) override
	{
		if (!captureEnabled || !shape(planes, channels, frames)) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
		start();
		const std::lock_guard<std::mutex> lock(waitMutex);
		const auto deadline = std::chrono::steady_clock::now() + timeout();
		while (input.availableFrames() < frameCount && !unavailable()) {
			if (captureReady.try_acquire_until(deadline)) {
				captureWakePending.exchange(false, std::memory_order_acq_rel);
			} else if (std::chrono::steady_clock::now() >= deadline) {
				break;
			}
		}
		if (unavailable() || !input.pop(planes, channels, frames)) return fail();
		captureStarted = true;
		return SOUNDSCAPER_PRO_OK;
	}

	soundscaper_pro_status write(
		const float *const *planes, uint32_t channels, uint32_t frames) override
	{
		if (!playbackEnabled || !shape(planes, channels, frames)) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
		if (unavailable()) return SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE;
		if (!output.push(planes, channels, frames)) return fail();
		start();
		// If the device stops during this write, prevent a later restart from playing the rejected packet.
		if (unavailable()) return fail();
		return SOUNDSCAPER_PRO_OK;
	}

private:
	bool unavailable() const
	{
		return failed.load(std::memory_order_acquire);
	}

	template <typename Plane> bool shape(Plane planes, uint32_t channels, uint32_t frames) const
	{
		if (planes == nullptr || channels != channelCount || frames != frameCount) return false;
		for (uint32_t channel = 0; channel < channels; ++channel) if (planes[channel] == nullptr) return false;
		return true;
	}

	void audioDeviceIOCallbackWithContext(
		const float *const *inputs, int inputChannels, float *const *outputs,
		int outputChannels, int frames, const juce::AudioIODeviceCallbackContext &) override
	{
		if (unavailable()) return clearOutput(outputs, outputChannels, frames);
		if (frames != static_cast<int>(deviceFrames)) return audioFault(outputs, outputChannels, frames);
		if (captureEnabled && !input.push(inputs, static_cast<uint32_t>(inputChannels), deviceFrames)) {
			audioFault(outputs, outputChannels, frames);
			return;
		}
		if (captureEnabled) signalCapture();
		if (playbackEnabled) {
			playbackStarted = playbackStarted || output.availableFrames() >= playbackStartFrames;
			if (playbackStarted) {
				const auto channels = static_cast<uint32_t>(outputChannels);
				const bool delivered = (asio || sharedWasapi)
					? readDeviceOutputPeriod(output, outputs, channels, deviceFrames, missedPlaybackPeriod)
					: output.pop(outputs, channels, deviceFrames);
				if (delivered && !unavailable()) return;
				if (!delivered) return audioFault(outputs, outputChannels, frames);
			}
		}
		clearOutput(outputs, outputChannels, frames);
	}

	void audioDeviceAboutToStart(juce::AudioIODevice *activeDevice) override
	{
		// JUCE also calls this after a driver reconfiguration.
		if (activeDevice->getCurrentSampleRate() != sampleRate
			|| activeDevice->getCurrentBufferSizeSamples() != static_cast<int>(deviceFrames)) {
			fail();
		}
	}
	// An automatic restart must never resume a stopped session's queued PCM.
	void audioDeviceStopped() override { fail(); }
	void audioDeviceError(const juce::String &) override { fail(); }

	void start()
	{
		const std::lock_guard<std::mutex> lock(startMutex);
		if (started) return;
		started = true;
		device->start(this);
	}

	soundscaper_pro_status fail()
	{
		failed.store(true, std::memory_order_release);
		signalCapture();
		return SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE;
	}

	void signalCapture()
	{
		// Keep one wake pending across the reader's readiness check and wait.
		if (!captureWakePending.exchange(true, std::memory_order_release)) captureReady.release();
	}

	void audioFault(float *const *outputs, int outputChannels, int frames)
	{
		fail();
		clearOutput(outputs, outputChannels, frames);
	}

	static void clearOutput(float *const *outputs, int outputChannels, int frames)
	{
		if (outputs == nullptr || frames <= 0) return;
		for (int channel = 0; channel < outputChannels; ++channel) {
			if (outputs[channel] != nullptr) std::fill_n(outputs[channel], frames, 0.0f);
		}
	}

	std::chrono::milliseconds timeout() const
	{
		if (sharedWasapi && !captureStarted) return std::chrono::milliseconds(500);
		const double milliseconds = (sharedWasapi ? 3000.0 : 2000.0)
			* static_cast<double>(std::max(frameCount, deviceFrames)) / sampleRate;
		return std::chrono::milliseconds(static_cast<int>(std::clamp(milliseconds, 10.0, 500.0)));
	}

	uint32_t queueFrames() const
	{
		// Leave room for one callback beyond the playback priming threshold.
		return std::max(16u * frameCount, playbackStartFrames + deviceFrames);
	}

	std::unique_ptr<juce::AudioIODevice> device;
	const uint32_t channelCount;
	const uint32_t frameCount;
	const uint32_t deviceFrames;
	const uint32_t sampleRate;
	const bool sharedWasapi;
	const bool asio;
	const uint32_t playbackStartFrames;
	const bool captureEnabled;
	const bool playbackEnabled;
	AudioFrameRing input;
	AudioFrameRing output;
	std::atomic<bool> failed{false};
	std::mutex startMutex;
	std::mutex waitMutex;
	CaptureSemaphore captureReady{0};
	std::atomic<bool> captureWakePending{false};
	bool started = false;
	bool playbackStarted = false; // Audio callback thread only.
	bool missedPlaybackPeriod = false; // Audio callback thread only.
	bool captureStarted = false; // Helper consumer only.
};

/**
 * `AudioDeviceManager::createAudioDeviceTypes` is a protected virtual, so it was
 * never callable the way this host called it, and JUCE 9 made that a hard error
 * rather than a warning. Building the one requested type from the static factory
 * is also the narrower thing to do: enumerating a backend no longer constructs
 * every other backend's device type as a side effect, which on Linux meant an
 * ALSA query could not be answered without JACK being brought up first.
 */
std::unique_ptr<juce::AudioIODeviceType> selectedType(const std::string &backend, [[maybe_unused]] bool exclusive)
{
	std::unique_ptr<juce::AudioIODeviceType> candidate;
#if JUCE_MAC
	if (backend == "coreaudio") candidate.reset(juce::AudioIODeviceType::createAudioIODeviceType_CoreAudio());
#elif JUCE_WINDOWS
	if (backend == "wasapi") {
		candidate.reset(juce::AudioIODeviceType::createAudioIODeviceType_WASAPI(exclusive
			? juce::WASAPIDeviceMode::exclusive
			: juce::WASAPIDeviceMode::shared));
	}
 #if JUCE_ASIO
	if (backend == "asio") candidate.reset(juce::AudioIODeviceType::createAudioIODeviceType_ASIO());
 #endif
#elif JUCE_LINUX
	if (backend == "alsa") candidate.reset(juce::AudioIODeviceType::createAudioIODeviceType_ALSA());
#endif
	return candidate;
}

} // namespace

std::unique_ptr<JuceAudioSession> createJuceAudioSession(std::unique_ptr<juce::AudioIODevice> device,
	const soundscaper_pro_audio_request &request, uint32_t deviceFrames, bool sharedWasapi)
{
	const std::string_view backend = request.backend == nullptr ? "" : request.backend;
	return std::make_unique<Session>(std::move(device), request, deviceFrames, sharedWasapi, backend == "asio",
		jucePlaybackStartFrames(backend, sharedWasapi, request.period_frames, deviceFrames));
}

soundscaper_pro_status enumerateJuceAudio(const std::string &backend, std::string &json)
{
	if (backend == "jack" || backend == "pipewire") return SOUNDSCAPER_PRO_UNSUPPORTED;
	auto type = selectedType(backend, false);
	if (type == nullptr && backend == "wasapi") type = selectedType(backend, true);
	if (type == nullptr) return SOUNDSCAPER_PRO_BACKEND_ABSENT;
	type->scanForDevices();
	std::ostringstream output;
	output << "[";
	bool first = true;
	for (const bool input : { false, true }) {
		const auto names = type->getDeviceNames(input);
		const auto defaultIndex = type->getDefaultDeviceIndex(input);
		const auto widths = backend == "wasapi" ? wasapiInventoryChannels(names, input) : std::vector<int>{};
		for (int index = 0; index < names.size(); ++index) {
			const auto name = escapeAudioDeviceJson(names[index].toStdString());
			if (!first) output << ",";
			first = false;
			output << "{\"handle\":\"" << name << "\",\"label\":\"" << name
				<< "\",\"direction\":\"" << (input ? "input" : "output") << "\"";
			if (index == defaultIndex) output << ",\"isDefault\":true";
			const auto width = widths.empty() ? 0 : widths[static_cast<std::size_t>(index)];
			if (width > 0) output << ",\"channelCount\":" << width;
			output << "}";
		}
	}
	output << "]";
	json = output.str();
	return SOUNDSCAPER_PRO_OK;
}

soundscaper_pro_audio_result openJuceAudio(
	const soundscaper_pro_audio_request &request, std::unique_ptr<JuceAudioSession> &session)
{
	soundscaper_pro_audio_result result{};
	result.status = SOUNDSCAPER_PRO_BACKEND_ABSENT;
	const std::string backend = request.backend == nullptr ? "" : request.backend;
	text(result.backend, backend);
	if (backend == "jack" || backend == "pipewire") {
		result.status = SOUNDSCAPER_PRO_UNSUPPORTED;
		text(result.detail, "PipeWire is supplied by the system-ABI adapter; JACK is discovery-only.");
		return result;
	}
	auto type = selectedType(backend, request.exclusive != 0u);
	if (type == nullptr) {
		text(result.detail, "The requested JUCE audio backend is absent.");
		return result;
	}
	if (backend == "asio" && request.exclusive == 0u) {
		result.status = SOUNDSCAPER_PRO_MODE_REFUSED;
		text(result.detail, "ASIO is an exclusive backend.");
		return result;
	}
	type->scanForDevices();
	const juce::String handle(request.device_handle == nullptr ? "" : request.device_handle);
	const juce::String inputName = request.direction == 0u || request.direction == 2u ? handle : juce::String();
	const juce::String outputName = request.direction == 1u || request.direction == 2u ? handle : juce::String();
	// `createDevice` hands back an owning raw pointer, so it is adopted here
	// rather than at the `Session` that eventually takes it: every refusal below
	// this line returns early, and each one used to drop the device on the floor.
	std::unique_ptr<juce::AudioIODevice> device(type->createDevice(outputName, inputName));
	if (device == nullptr) {
		result.status = SOUNDSCAPER_PRO_DEVICE_UNAVAILABLE;
		text(result.detail, "The requested opaque device handle is unavailable.");
		return result;
	}
	if (backend == "asio") {
		const auto rates = device->getAvailableSampleRates();
		// JUCE otherwise substitutes its first available rate and retunes the device before returning.
		if (!rates.isEmpty() && !rates.contains(request.sample_rate)) {
			result.status = SOUNDSCAPER_PRO_FORMAT_REFUSED;
			text(result.detail, "The ASIO device does not support the requested sample rate.");
			return result;
		}
	}
	juce::BigInteger inputs;
	juce::BigInteger outputs;
	if (request.direction == 0u || request.direction == 2u) inputs.setRange(0, static_cast<int>(request.channel_count), true);
	if (request.direction == 1u || request.direction == 2u) outputs.setRange(0, static_cast<int>(request.channel_count), true);
	const juce::String error = device->open(inputs, outputs, request.sample_rate, request.period_frames);
	if (error.isNotEmpty()) {
		result.status = SOUNDSCAPER_PRO_FORMAT_REFUSED;
		text(result.detail, error.toStdString());
		return result;
	}
	if ((!inputs.isZero() && device->getActiveInputChannels() != inputs)
		|| (!outputs.isZero() && device->getActiveOutputChannels() != outputs)) {
		device->close();
		result.status = SOUNDSCAPER_PRO_FORMAT_REFUSED;
		text(result.detail, "The device did not activate the requested audio channels.");
		return result;
	}
	const auto callbackFrames = device->getCurrentBufferSizeSamples();
	// WASAPI shared mode uses the driver's period. Preserve the helper's exact
	// packet size by regrouping frames locally, with no change to the sample rate.
	const bool sharedWasapi = backend == "wasapi" && request.exclusive == 0u;
	if (device->getCurrentSampleRate() != request.sample_rate || callbackFrames < 1 || callbackFrames > 16384
		|| (!sharedWasapi && static_cast<uint32_t>(callbackFrames) != request.period_frames)) {
		device->close();
		result.status = SOUNDSCAPER_PRO_FORMAT_REFUSED;
		text(result.detail, "The device substituted a sample rate or period.");
		return result;
	}
	session = createJuceAudioSession(std::move(device), request, static_cast<uint32_t>(callbackFrames), sharedWasapi);
	result.status = SOUNDSCAPER_PRO_OK;
	result.sample_rate = request.sample_rate;
	result.period_frames = request.period_frames;
	result.channel_count = request.channel_count;
	result.exclusive = request.exclusive;
	return result;
}

soundscaper_pro_status readJuceAudio(JuceAudioSession &session, float **planes, uint32_t channels, uint32_t frames)
{
	return session.read(planes, channels, frames);
}

soundscaper_pro_status writeJuceAudio(
	JuceAudioSession &session, const float *const *planes, uint32_t channels, uint32_t frames)
{
	return session.write(planes, channels, frames);
}

} // namespace soundscaper
