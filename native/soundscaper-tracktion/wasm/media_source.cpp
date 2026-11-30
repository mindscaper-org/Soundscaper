// SPDX-License-Identifier: AGPL-3.0-only

#include <emscripten.h>
#include <emscripten/wasmfs.h>
#include <unistd.h>
#include <cerrno>
#include <cmath>

#include "backend.h"
#include "memory_backend.h"
#include "wasmfs.h"

extern "C" void tracktion_bind_media_source(backend_t backend, int token, double byteLength);
extern "C" double tracktion_file_size(uintptr_t backend, uintptr_t file);
extern "C" void _wasmfs_jsimpl_alloc_file(uintptr_t backend, uintptr_t file);
extern "C" void _wasmfs_jsimpl_free_file(uintptr_t backend, uintptr_t file);
extern "C" int _wasmfs_jsimpl_read(uintptr_t backend, uintptr_t file, const uint8_t*, size_t, off_t);
extern "C" int32_t soundscaper_tracktion_read_reversed_wave(uint8_t*, size_t, uint64_t offset, uint64_t fileBytes,
	uint32_t headerBytes, uint32_t frameBytes, void*, int32_t (*)(void*, uint8_t*, size_t, uint64_t));

namespace
{
constexpr double maximumSafeByteOffset = 9007199254740991.0;

struct ReverseWaveView
{
	uint64_t byteLength = 0;
	uint32_t headerBytes = 0;
	uint32_t frameBytes = 0;
};

bool validByteSize(double size)
{
	return size >= 0 && size <= maximumSafeByteOffset && size == std::floor(size);
}

// Use the pinned JSImpl callbacks for input and a wide result for file size.
class TracktionFile final : public wasmfs::DataFile
{
public:
	TracktionFile(mode_t mode, wasmfs::Backend* backend, ReverseWaveView view) : DataFile(mode, backend), reverse(view)
	{
		_wasmfs_jsimpl_alloc_file(backendIndex(), fileIndex());
	}
	~TracktionFile() override { _wasmfs_jsimpl_free_file(backendIndex(), fileIndex()); }

private:
	const ReverseWaveView reverse;
	uintptr_t backendIndex() { return reinterpret_cast<uintptr_t>(getBackend()); }
	uintptr_t fileIndex() { return reinterpret_cast<uintptr_t>(this); }
	int open(wasmfs::oflags_t) override { return 0; }
	int close() override { return 0; }
	int flush() override { return 0; }
	int setSize(off_t) override { return -EOPNOTSUPP; }
	ssize_t write(const uint8_t*, size_t, off_t) override { return -EOPNOTSUPP; }
	ssize_t read(uint8_t* bytes, size_t length, off_t offset) override
	{
		if (offset < 0) return -EINVAL;
		if (reverse.frameBytes == 0) return readForward(this, bytes, length, static_cast<uint64_t>(offset));
		const auto result = soundscaper_tracktion_read_reversed_wave(bytes, length, static_cast<uint64_t>(offset), reverse.byteLength,
			reverse.headerBytes, reverse.frameBytes, this, readForward);
		return result >= 0 ? result : -EIO;
	}
	static int32_t readForward(void* context, uint8_t* bytes, size_t length, uint64_t offset)
	{
		auto& file = *static_cast<TracktionFile*>(context);
		return _wasmfs_jsimpl_read(file.backendIndex(), file.fileIndex(), bytes, length, static_cast<off_t>(offset));
	}
	off_t getSize() override
	{
		static_assert(sizeof(off_t) == sizeof(int64_t));
		const auto size = tracktion_file_size(backendIndex(), fileIndex());
		return validByteSize(size) ? static_cast<off_t>(size) : -EIO;
	}
};

class TracktionFileBackend final : public wasmfs::Backend
{
public:
	ReverseWaveView nextReverseView;

private:
	std::shared_ptr<wasmfs::DataFile> createFile(mode_t mode) override { return std::make_shared<TracktionFile>(mode, this, nextReverseView); }
	std::shared_ptr<wasmfs::Directory> createDirectory(mode_t mode) override { return std::make_shared<wasmfs::MemoryDirectory>(mode, this); }
	std::shared_ptr<wasmfs::Symlink> createSymlink(std::string target) override
	{
		return std::make_shared<wasmfs::MemorySymlink>(std::move(target), this);
	}
};

}

// Called by the browser project worker while staging a worker-owned Edit.
extern "C" EMSCRIPTEN_KEEPALIVE int soundscaper_create_media_source(const char* path, int token, double byteLength,
	uint32_t reverseHeaderBytes, uint32_t reverseFrameBytes)
{
	if (path == nullptr || token <= 0 || byteLength < 44 || !validByteSize(byteLength)) return 0;
	const auto length = static_cast<uint64_t>(byteLength);
	if (reverseHeaderBytes != 0 || reverseFrameBytes != 0)
	{
		if (reverseHeaderBytes < 44 || reverseHeaderBytes >= length || reverseFrameBytes == 0
			|| reverseFrameBytes > 32 * sizeof(float) || reverseFrameBytes % sizeof(float) != 0
			|| (length - reverseHeaderBytes) % reverseFrameBytes != 0) return 0;
	}
	static auto& files = *static_cast<TracktionFileBackend*>(wasmfs::wasmFS.addBackend(std::make_unique<TracktionFileBackend>()));
	const auto backend = reinterpret_cast<backend_t>(&files);
	// Only the staging worker creates these files. Each reader owns its layout.
	files.nextReverseView = {length, reverseHeaderBytes, reverseFrameBytes};
	tracktion_bind_media_source(backend, token, byteLength);
	const auto fd = wasmfs_create_file(path, 0444, backend);
	tracktion_bind_media_source(backend, 0, 0);
	return fd >= 0 && close(fd) == 0;
}
