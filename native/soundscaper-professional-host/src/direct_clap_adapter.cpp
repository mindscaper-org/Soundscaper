/* SPDX-License-Identifier: AGPL-3.0-only */

#include "direct_clap_adapter.h"
#include "direct_clap_audio_ports.h"
#include "direct_clap_gui.h"
#include "direct_clap_parameters.h"
#include "juce_message_dispatcher.h"

#include <clap/clap.h>
#include <juce_core/juce_core.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cstring>
#include <memory>
#include <set>
#include <string_view>
#include <vector>

#if defined(_WIN32)
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#endif

namespace soundscaper {
namespace {

struct HostState {
	std::weak_ptr<HostState> self;
	std::atomic<const clap_plugin_t *> plugin{nullptr};
	std::atomic<bool> callbackQueued{false};
};

const void *hostExtension(const clap_host_t *, const char *) { return nullptr; }
void requestRestart(const clap_host_t *) {}
void requestProcess(const clap_host_t *) {}
void requestCallback(const clap_host_t *host)
{
	auto *raw = host == nullptr ? nullptr : static_cast<HostState *>(host->host_data);
	auto state = raw == nullptr ? std::shared_ptr<HostState>() : raw->self.lock();
	if (state == nullptr || state->callbackQueued.exchange(true, std::memory_order_acq_rel)) return;
	if (!postJuceMessageTask([state]() {
		state->callbackQueued.store(false, std::memory_order_release);
		const auto *plugin = state->plugin.load(std::memory_order_acquire);
		if (plugin != nullptr) plugin->on_main_thread(plugin);
	})) state->callbackQueued.store(false, std::memory_order_release);
}

struct EmptyEvents {
	clap_input_events_t input{};
	clap_output_events_t output{};
	EmptyEvents()
	{
		input.ctx = this;
		input.size = [](const clap_input_events_t *) -> uint32_t { return 0u; };
		input.get = [](const clap_input_events_t *, uint32_t) -> const clap_event_header_t * { return nullptr; };
		output.ctx = this;
		output.try_push = [](const clap_output_events_t *, const clap_event_header_t *) -> bool { return false; };
	}
};

std::unique_ptr<clap_host_t> makeHost(const std::shared_ptr<HostState> &state)
{
	state->self = state;
	return std::make_unique<clap_host_t>(clap_host_t{
		CLAP_VERSION,
		state.get(),
		"Soundscaper",
		"Soundscaper",
		"https://soundscaper.org",
		"29",
		hostExtension,
		requestRestart,
		requestProcess,
		requestCallback,
	});
}

class PluginLibrary {
public:
	PluginLibrary() = default;
	PluginLibrary(const PluginLibrary &) = delete;
	PluginLibrary &operator=(const PluginLibrary &) = delete;

	~PluginLibrary()
	{
#if defined(_WIN32)
		if (handle != nullptr) FreeLibrary(handle);
#endif
	}

	bool open(const std::string &path)
	{
#if defined(_WIN32)
		const juce::String nativePath(path);
		handle = LoadLibraryExW(nativePath.toWideCharPointer(), nullptr,
			LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
		return handle != nullptr;
#else
		return library.open(juce::String(path));
#endif
	}

	void *function(const char *name)
	{
#if defined(_WIN32)
		return handle == nullptr ? nullptr : reinterpret_cast<void *>(GetProcAddress(handle, name));
#else
		return library.getFunction(name);
#endif
	}

private:
#if defined(_WIN32)
	HMODULE handle = nullptr;
#else
	juce::DynamicLibrary library;
#endif
};

struct LoadedClap {
	PluginLibrary library;
	const clap_plugin_entry_t *entry = nullptr;
	const clap_plugin_factory_t *factory = nullptr;
	std::string path;
	bool initialized = false;

	~LoadedClap() { if (initialized) entry->deinit(); }
};

std::unique_ptr<LoadedClap> load(const std::string &path)
{
	auto loaded = std::make_unique<LoadedClap>();
	loaded->path = path;
	if (!loaded->library.open(path)) return nullptr;
	loaded->entry = reinterpret_cast<const clap_plugin_entry_t *>(loaded->library.function("clap_entry"));
	if (loaded->entry == nullptr || !clap_version_is_compatible(loaded->entry->clap_version)) return nullptr;
	loaded->initialized = loaded->entry->init(path.c_str());
	if (!loaded->initialized) return nullptr;
	loaded->factory = static_cast<const clap_plugin_factory_t *>(
		loaded->entry->get_factory(CLAP_PLUGIN_FACTORY_ID));
	if (loaded->factory == nullptr) return nullptr;
	return loaded;
}

class DescriptorIds {
public:
	explicit DescriptorIds(uint32_t count) : capacity(count * SOUNDSCAPER_PRO_MAX_TEXT) {}
	DescriptorIds(DescriptorIds &&) = delete;
	DescriptorIds &operator=(DescriptorIds &&) = delete;

	bool insert(const clap_plugin_descriptor_t *descriptor)
	{
		if (descriptor == nullptr || descriptor->id == nullptr) return false;
		const std::string_view id(descriptor->id);
		if (id.empty() || id.size() >= SOUNDSCAPER_PRO_MAX_TEXT) return false;
		const auto position = ids.lower_bound(id);
		if (position != ids.end() && *position == id) return false;
		if (id.size() > remaining) {
			// One fallback allocation holds even the maximum length for every descriptor.
			// Earlier keys continue to refer to the inline buffer.
			storage = std::make_unique_for_overwrite<char[]>(capacity);
			next = storage.get();
			remaining = capacity;
		}
		std::memcpy(next, id.data(), id.size());
		ids.emplace_hint(position, next, id.size());
		next += id.size();
		remaining -= id.size();
		return true;
	}

private:
	char buffer[4096];
	const size_t capacity;
	std::unique_ptr<char[]> storage;
	char *next = buffer;
	size_t remaining = sizeof(buffer);
	std::set<std::string_view> ids;
};

void text(char *destination, const char *value)
{
	const size_t length = value == nullptr ? 0u
		: std::min(std::strlen(value), static_cast<size_t>(SOUNDSCAPER_PRO_MAX_TEXT - 1u));
	if (length > 0u) std::memcpy(destination, value, length);
	destination[length] = '\0';
}

bool isInstrument(const clap_plugin_descriptor_t &descriptor)
{
	if (descriptor.features == nullptr) return false;
	for (const char *const *feature = descriptor.features; *feature != nullptr; ++feature) {
		if (std::strcmp(*feature, CLAP_PLUGIN_FEATURE_INSTRUMENT) == 0) return true;
	}
	return false;
}

struct StateWriter {
	// Keep common small states local until the vendor needs a larger buffer.
	std::array<uint8_t, 256u> inlineBytes;
	std::vector<uint8_t> heapBytes;
	size_t length = 0u;
	bool overflow = false;
	clap_ostream_t stream{};
	StateWriter()
	{
		stream.ctx = this;
		stream.write = [](const clap_ostream_t *stream, const void *buffer, uint64_t size) -> int64_t {
			auto &writer = *static_cast<StateWriter *>(stream->ctx);
			if (size > SOUNDSCAPER_PRO_MAX_STATE_BYTES - writer.length) {
				writer.overflow = true;
				return -1;
			}
			if (size == 0u) return 0;
			const auto *begin = static_cast<const uint8_t *>(buffer);
			const auto count = static_cast<size_t>(size);
			const size_t end = writer.length + count;
			if (end <= writer.inlineBytes.size()) {
				std::memcpy(writer.inlineBytes.data() + writer.length, begin, count);
			} else {
				if (writer.heapBytes.empty() && writer.length > 0u) {
					writer.heapBytes.reserve(end);
					writer.heapBytes.insert(writer.heapBytes.end(), writer.inlineBytes.data(),
						writer.inlineBytes.data() + writer.length);
				}
				writer.heapBytes.insert(writer.heapBytes.end(), begin, begin + count);
			}
			writer.length = end;
			return static_cast<int64_t>(size);
		};
	}
};

struct StateReader {
	const uint8_t *bytes;
	size_t length;
	size_t offset = 0u;
	clap_istream_t stream{};
	StateReader(const uint8_t *source, size_t size) : bytes(source), length(size)
	{
		stream.ctx = this;
		stream.read = [](const clap_istream_t *stream, void *buffer, uint64_t size) -> int64_t {
			auto &reader = *static_cast<StateReader *>(stream->ctx);
			const size_t remaining = reader.length - reader.offset;
			const size_t count = std::min(static_cast<size_t>(size), remaining);
			if (count > 0u) std::memcpy(buffer, reader.bytes + reader.offset, count);
			reader.offset += count;
			return static_cast<int64_t>(count);
		};
	}
};

class Instance final : public DirectClapInstance {
public:
	Instance(std::unique_ptr<LoadedClap> module, const clap_plugin_t *opened,
		std::unique_ptr<clap_host_t> hostValue, std::shared_ptr<HostState> hostStateValue,
		uint32_t maximumFrames, ClapAudioTopology topologyValue)
		: loaded(std::move(module)), plugin(opened), host(std::move(hostValue)), ceiling(maximumFrames),
		topology(topologyValue), hostState(std::move(hostStateValue)), parameters(opened)
	{
		// CLAP latency stays fixed while active and can only be queried on the main thread.
		const auto *latency = static_cast<const clap_plugin_latency_t *>(plugin->get_extension(plugin, CLAP_EXT_LATENCY));
		if (latency != nullptr) latencyFrames = latency->get(plugin);
		stateExtension = static_cast<const clap_plugin_state_t *>(plugin->get_extension(plugin, CLAP_EXT_STATE));
		guiExtension = static_cast<const clap_plugin_gui_t *>(plugin->get_extension(plugin, CLAP_EXT_GUI));
	}

	~Instance() override
	{
		closeVendorWindow();
		hostState->plugin.store(nullptr, std::memory_order_release);
		plugin->stop_processing(plugin);
		plugin->deactivate(plugin);
		plugin->destroy(plugin);
	}

	void audioTopology(uint32_t &inputs, uint32_t &outputs) const override
	{
		inputs = topology.inputChannels;
		outputs = topology.outputChannels;
	}

	soundscaper_pro_status process(
		const float *const *inputs, uint32_t inputChannels, float **outputs,
		uint32_t outputChannels, uint32_t frames) override
	{
		if (frames == 0u || frames > ceiling || inputChannels != topology.inputChannels
			|| outputChannels != topology.outputChannels
			|| (inputChannels > 0u && inputs == nullptr) || outputs == nullptr) {
			return SOUNDSCAPER_PRO_FORMAT_REFUSED;
		}
		clap_audio_buffer_t inputBuffer{};
		clap_audio_buffer_t outputBuffer{};
		inputBuffer.data32 = const_cast<float **>(inputs);
		inputBuffer.channel_count = inputChannels;
		outputBuffer.data32 = outputs;
		outputBuffer.channel_count = outputChannels;
		clap_process_t request{};
		request.steady_time = -1;
		request.frames_count = frames;
		request.audio_inputs = inputChannels == 0u ? nullptr : &inputBuffer;
		request.audio_inputs_count = inputChannels == 0u ? 0u : 1u;
		request.audio_outputs = outputChannels == 0u ? nullptr : &outputBuffer;
		request.audio_outputs_count = outputChannels == 0u ? 0u : 1u;
		request.in_events = &events.input;
		request.out_events = &events.output;
		const clap_process_status status = plugin->process(plugin, &request);
		return status == CLAP_PROCESS_ERROR ? SOUNDSCAPER_PRO_PLUGIN_MALFORMED : SOUNDSCAPER_PRO_OK;
	}

	uint32_t latency() const override { return latencyFrames; }

	soundscaper_pro_status saveState(uint8_t *bytes, size_t capacity, size_t &written) override
	{
		if (stateExtension == nullptr) return SOUNDSCAPER_PRO_UNSUPPORTED;
		StateWriter writer;
		const bool saved = stateExtension->save(plugin, &writer.stream);
		if (writer.overflow) return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
		if (!saved) return SOUNDSCAPER_PRO_STATE_REJECTED;
		written = writer.length;
		if (written > capacity) return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
		if (written == 0u) return SOUNDSCAPER_PRO_OK;
		if (bytes == nullptr) return SOUNDSCAPER_PRO_STATE_REJECTED;
		std::memcpy(bytes, writer.heapBytes.empty() ? writer.inlineBytes.data() : writer.heapBytes.data(), written);
		return SOUNDSCAPER_PRO_OK;
	}

	soundscaper_pro_status loadState(const uint8_t *bytes, size_t length) override
	{
		if (stateExtension == nullptr) return SOUNDSCAPER_PRO_UNSUPPORTED;
		if (length > SOUNDSCAPER_PRO_MAX_STATE_BYTES || (length > 0u && bytes == nullptr)) {
			return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
		}
		StateReader reader(bytes, length);
		return stateExtension->load(plugin, &reader.stream)
			? SOUNDSCAPER_PRO_OK : SOUNDSCAPER_PRO_STATE_REJECTED;
	}

	bool hasVendorUi() const override { return guiExtension != nullptr; }
	soundscaper_pro_status capabilities(soundscaper_pro_plugin_capability_report &report) const override
	{
		report = {parameters.count(), hasVendorUi() ? 1u : 0u};
		return parameters.valid() ? SOUNDSCAPER_PRO_OK : SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	}
	soundscaper_pro_status describeParameters(std::vector<soundscaper_pro_plugin_parameter> &out) const override
	{ return parameters.describe(out); }
	soundscaper_pro_status readParameter(uint32_t index, double &out) const override { return parameters.read(index, out); }
	soundscaper_pro_status writeParameter(uint32_t index, double value) override { return parameters.write(index, value); }

	soundscaper_pro_status openVendorWindow(const std::string &opaqueId) override
	{
		if (opaqueId.empty()) return SOUNDSCAPER_PRO_UNSUPPORTED;
		if (guiExtension == nullptr || guiOpen) return guiOpen ? SOUNDSCAPER_PRO_OK : SOUNDSCAPER_PRO_UNSUPPORTED;
#if defined(_WIN32)
		const char *api = CLAP_WINDOW_API_WIN32;
#elif defined(__APPLE__)
		const char *api = CLAP_WINDOW_API_COCOA;
#else
		const char *api = CLAP_WINDOW_API_X11;
#endif
		if (!showClapFloatingWindow(plugin, *guiExtension, api)) return SOUNDSCAPER_PRO_UNSUPPORTED;
		guiOpen = true;
		return SOUNDSCAPER_PRO_OK;
	}

	void closeVendorWindow() override
	{
		if (!guiOpen || guiExtension == nullptr) return;
		guiExtension->hide(plugin);
		guiExtension->destroy(plugin);
		guiOpen = false;
	}

private:
	std::unique_ptr<LoadedClap> loaded;
	const clap_plugin_t *plugin;
	std::unique_ptr<clap_host_t> host;
	const uint32_t ceiling;
	const ClapAudioTopology topology;
	std::shared_ptr<HostState> hostState;
	DirectClapParameters parameters;
	uint32_t latencyFrames = 0u;
	const clap_plugin_state_t *stateExtension = nullptr;
	const clap_plugin_gui_t *guiExtension = nullptr;
	EmptyEvents events;
	bool guiOpen = false;
};

} // namespace

soundscaper_pro_status scanDirectClap(
	const std::string &path, std::vector<soundscaper_pro_plugin_description> &descriptions)
{
	auto loaded = load(path);
	if (loaded == nullptr) return SOUNDSCAPER_PRO_PLUGIN_UNREADABLE;
	const uint32_t count = loaded->factory->get_plugin_count(loaded->factory);
	if (count == 0u || count > SOUNDSCAPER_PRO_MAX_PLUGIN_DESCRIPTORS) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	DescriptorIds stableIds(count);
	for (uint32_t index = 0u; index < count; ++index) {
		const auto *descriptor = loaded->factory->get_plugin_descriptor(loaded->factory, index);
		if (!stableIds.insert(descriptor)) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
		soundscaper_pro_plugin_description description{};
		description.status = SOUNDSCAPER_PRO_OK;
		std::strncpy(description.format, "clap", sizeof(description.format) - 1u);
		text(description.stable_id, descriptor->id);
		text(description.name, descriptor->name);
		text(description.vendor, descriptor->vendor);
		text(description.version, descriptor->version);
		description.is_instrument = isInstrument(*descriptor) ? 1u : 0u;
		auto hostState = std::make_shared<HostState>();
		auto host = makeHost(hostState);
		const clap_plugin_t *plugin = loaded->factory->create_plugin(loaded->factory, host.get(), descriptor->id);
		hostState->plugin.store(plugin, std::memory_order_release);
		const bool initialized = plugin != nullptr && plugin->init(plugin);
		ClapAudioTopology topology;
		const bool topologyValid = initialized && readClapAudioTopology(plugin, topology);
		hostState->plugin.store(nullptr, std::memory_order_release);
		if (plugin != nullptr) plugin->destroy(plugin);
		if (!initialized) description.status = SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
		else if (!topologyValid) description.status = SOUNDSCAPER_PRO_FORMAT_REFUSED;
		else {
			description.input_channels = topology.inputChannels;
			description.output_channels = topology.outputChannels;
		}
		descriptions.push_back(description);
	}
	std::sort(descriptions.begin(), descriptions.end(), [](const auto &left, const auto &right) {
		return std::strcmp(left.stable_id, right.stable_id) < 0;
	});
	return SOUNDSCAPER_PRO_OK;
}

soundscaper_pro_status openDirectClap(
	const std::string &path, const std::string &stableId, double sampleRate, uint32_t maximumFrames,
	std::unique_ptr<DirectClapInstance> &instance)
{
	auto loaded = load(path);
	if (loaded == nullptr) return SOUNDSCAPER_PRO_PLUGIN_UNREADABLE;
	const uint32_t count = loaded->factory->get_plugin_count(loaded->factory);
	if (count == 0u || count > SOUNDSCAPER_PRO_MAX_PLUGIN_DESCRIPTORS) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	const clap_plugin_descriptor_t *descriptor = nullptr;
	DescriptorIds stableIds(count);
	for (uint32_t index = 0u; index < count; ++index) {
		const auto *candidate = loaded->factory->get_plugin_descriptor(loaded->factory, index);
		if (!stableIds.insert(candidate)) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
		if (stableId == candidate->id) descriptor = candidate;
	}
	if (descriptor == nullptr || isInstrument(*descriptor)) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	auto hostState = std::make_shared<HostState>();
	auto host = makeHost(hostState);
	const clap_plugin_t *plugin = loaded->factory->create_plugin(loaded->factory, host.get(), descriptor->id);
	hostState->plugin.store(plugin, std::memory_order_release);
	const bool initialized = plugin != nullptr && plugin->init(plugin);
	ClapAudioTopology topology;
	const bool topologyValid = initialized && readClapAudioTopology(plugin, topology);
	const bool activated = topologyValid && plugin->activate(plugin, sampleRate, 1u, maximumFrames);
	const bool processing = activated && plugin->start_processing(plugin);
	if (!processing) {
		hostState->plugin.store(nullptr, std::memory_order_release);
		if (activated) plugin->deactivate(plugin);
		if (plugin != nullptr) plugin->destroy(plugin);
		return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
	}
	instance = std::make_unique<Instance>(
		std::move(loaded), plugin, std::move(host), std::move(hostState), maximumFrames, topology);
	return SOUNDSCAPER_PRO_OK;
}

} // namespace soundscaper
