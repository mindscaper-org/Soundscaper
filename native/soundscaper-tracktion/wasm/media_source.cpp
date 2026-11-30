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
extern "C" void tracktion_bind_render_output(backend_t backend);
extern "C" double tracktion_file_size(uintptr_t backend, uintptr_t file);
extern "C" void _wasmfs_jsimpl_alloc_file(uintptr_t backend, uintptr_t file);
extern "C" void _wasmfs_jsimpl_free_file(uintptr_t backend, uintptr_t file);
extern "C" int _wasmfs_jsimpl_read(uintptr_t backend, uintptr_t file, const uint8_t*, size_t, off_t);
extern "C" int _wasmfs_jsimpl_write(uintptr_t backend, uintptr_t file, const uint8_t*, size_t, off_t);

namespace
{
constexpr double maximumSafeByteOffset = 9007199254740991.0;

bool validByteSize(double size)
{
	return size >= 0 && size <= maximumSafeByteOffset && size == std::floor(size);
}

// Use the pinned JSImpl callbacks for I/O and a wide result for file size.
class TracktionFile final : public wasmfs::DataFile
{
public:
	TracktionFile(mode_t mode, wasmfs::Backend* backend) : DataFile(mode, backend)
	{
		_wasmfs_jsimpl_alloc_file(backendIndex(), fileIndex());
	}
	~TracktionFile() override { _wasmfs_jsimpl_free_file(backendIndex(), fileIndex()); }

private:
	uintptr_t backendIndex() { return reinterpret_cast<uintptr_t>(getBackend()); }
	uintptr_t fileIndex() { return reinterpret_cast<uintptr_t>(this); }
	int open(wasmfs::oflags_t) override { return 0; }
	int close() override { return 0; }
	int flush() override { return 0; }
	int setSize(off_t) override { return -EOPNOTSUPP; }
	ssize_t write(const uint8_t* bytes, size_t length, off_t offset) override
	{
		return _wasmfs_jsimpl_write(backendIndex(), fileIndex(), bytes, length, offset);
	}
	ssize_t read(uint8_t* bytes, size_t length, off_t offset) override
	{
		return _wasmfs_jsimpl_read(backendIndex(), fileIndex(), bytes, length, offset);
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
	std::shared_ptr<wasmfs::DataFile> createFile(mode_t mode) override { return std::make_shared<TracktionFile>(mode, this); }
	std::shared_ptr<wasmfs::Directory> createDirectory(mode_t mode) override { return std::make_shared<wasmfs::MemoryDirectory>(mode, this); }
	std::shared_ptr<wasmfs::Symlink> createSymlink(std::string target) override
	{
		return std::make_shared<wasmfs::MemorySymlink>(std::move(target), this);
	}
};

backend_t makeBackend()
{
	return reinterpret_cast<backend_t>(wasmfs::wasmFS.addBackend(std::make_unique<TracktionFileBackend>()));
}
}

// Called by the browser project worker while staging a worker-owned Edit.
extern "C" EMSCRIPTEN_KEEPALIVE int soundscaper_create_media_source(const char* path, int token, double byteLength)
{
	if (path == nullptr || token <= 0 || byteLength < 44 || !validByteSize(byteLength)) return 0;
	static const auto backend = makeBackend();
	tracktion_bind_media_source(backend, token, byteLength);
	const auto fd = wasmfs_create_file(path, 0444, backend);
	tracktion_bind_media_source(backend, 0, 0);
	return fd >= 0 && close(fd) == 0;
}

extern "C" EMSCRIPTEN_KEEPALIVE int soundscaper_mount_render_output()
{
	static const auto backend = makeBackend();
	tracktion_bind_render_output(backend);
	return wasmfs_create_directory("/stream-exchange/output", 0700, backend) == 0;
}
