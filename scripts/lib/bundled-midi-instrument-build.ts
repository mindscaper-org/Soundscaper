/* SPDX-License-Identifier: AGPL-3.0-only */
import { chmodSync, cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { BUNDLED_SURGE_DATA_PATH, bundledNativePlugins } from '../../desktop/bundled-native-plugins.ts';
import { stageBundledVst3 } from './bundled-vst3-staging.ts';

interface EngineBuild {
	readonly id: 'surge-xt' | 'dexed';
	readonly target: string;
	readonly sourceRoot: string;
	readonly workSourceRoot: string;
	readonly buildRoot: string;
	readonly targetName: string;
	readonly configure: readonly string[];
	readonly build: readonly string[];
	readonly output: string;
}
interface Options {
	readonly target: string;
	readonly sourceRoots: Readonly<Record<'surge-xt' | 'dexed', string>>;
	readonly buildRoot: string;
	readonly installRoot: string;
	readonly macosSdkPath?: string;
}

export function createBundledMidiInstrumentBuildPlan(options: Options) {
	const plugins = bundledNativePlugins(options.target).filter(plugin => plugin.classification === 'instrument');
	const root = absolute(options.buildRoot), installRoot = absolute(options.installRoot);
	const selection = options.target.startsWith('win-') ? ['-A', options.target === 'win-arm64' ? 'ARM64' : 'x64'] : [];
	const macArm64 = options.target === 'mac-arm64';
	const engines = plugins.map(plugin => {
		const id = plugin.id as 'surge-xt' | 'dexed';
		const workSourceRoot = join(root, `${id}-source`), buildRoot = join(root, `${id}-build`);
		const targetName = id === 'surge-xt' ? 'surge-xt_VST3' : 'Dexed_VST3';
		const configure = ['-S', workSourceRoot, '-B', buildRoot, ...selection, '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_TESTING=OFF',
			'-DJUCE_COPY_PLUGIN_AFTER_BUILD=FALSE', ...(id === 'surge-xt' ? ['-DSURGE_BUILD_FX=OFF', '-DSURGE_BUILD_TESTRUNNER=OFF',
				'-DCMAKE_POLICY_VERSION_MINIMUM=3.5', // Surge's pinned libsamplerate predates the CMake 4 policy floor.
				'-DSURGE_COPY_AFTER_BUILD=OFF', '-DSURGE_COPY_TO_PRODUCTS=OFF', '-DSURGE_SKIP_STANDALONE=ON',
				'-DSURGE_SKIP_WERROR=ON', `-DSURGE_SKIP_LUA=${options.target === 'win-arm64' ? 'ON' : 'OFF'}`] : ['-DBUILD_ID=Soundscaper'])];
		if (macArm64) configure.push('-DCMAKE_OSX_ARCHITECTURES=arm64', `-DCMAKE_OSX_SYSROOT=${absolute(options.macosSdkPath)}`);
		const artefacts = id === 'surge-xt' ? 'src/surge-xt/surge-xt_artefacts' : 'source/Dexed_artefacts';
		const output = join(buildRoot, artefacts, 'Release/VST3', `${plugin.name}.vst3`);
		const build = ['--build', buildRoot, '--config', 'Release', '--target', targetName, '--parallel', macArm64 ? '1' : '2'];
		return Object.freeze({ id, target: options.target, sourceRoot: absolute(options.sourceRoots[id]), workSourceRoot, buildRoot, targetName,
			configure: Object.freeze(configure), build: Object.freeze(build), output });
	});
	return Object.freeze({ target: options.target, installRoot, engines: Object.freeze(engines) });
}

/** Compile private working copies; the authenticated source snapshots remain unchanged. */
export function executeBundledMidiInstrumentBuild(plan: ReturnType<typeof createBundledMidiInstrumentBuildPlan>): void {
	for (const engine of plan.engines) {
		prepareBundledMidiInstrumentSources(engine);
		for (const args of [engine.configure, engine.build]) {
			const result = spawnSync('cmake', args, { stdio: 'inherit', shell: false });
			if (result.error) throw result.error;
			if (result.status !== 0) throw new Error(`Bundled ${engine.id} native build failed (${result.status}).`);
		}
		stageBundledMidiInstrument(engine, plan.installRoot);
	}
}

export function stageBundledMidiInstrument(engine: EngineBuild, installRoot: string): void {
	const destination = join(installRoot, 'runtime/instruments', engine.id === 'dexed' ? 'Dexed.vst3' : 'Surge XT.vst3');
	stageBundledVst3(engine.output, destination, engine.target);
	if (engine.id === 'surge-xt') cpSync(join(engine.sourceRoot, 'resources/data'),
		join(installRoot, 'runtime', BUNDLED_SURGE_DATA_PATH), { recursive: true });
}

export function prepareBundledMidiInstrumentSources(engine: EngineBuild): void {
	mkdirSync(engine.workSourceRoot, { recursive: true });
	cpSync(engine.sourceRoot, engine.workSourceRoot, { recursive: true, force: true });
	const writable = (path: string) => {
		const metadata = lstatSync(path);
		if (metadata.isSymbolicLink() || !metadata.isDirectory() && !metadata.isFile()) throw new Error('A bundled instrument working source must contain only regular files and directories.');
		chmodSync(path, metadata.isDirectory() ? 0o700 : 0o600);
		if (metadata.isDirectory()) for (const name of readdirSync(path)) writable(join(path, name));
	};
	writable(engine.workSourceRoot);
	patchWorkingSource(engine);
}

function patchWorkingSource(engine: EngineBuild): void {
	const patch = (file: string, from: string, to: string) => {
		const path = join(engine.workSourceRoot, file), source = readFileSync(path, 'utf8');
		if (!source.includes(from)) throw new Error(`The pinned ${engine.id} source patch does not apply: ${file}`);
		chmodSync(path, 0o600);
		writeFileSync(path, source.replaceAll(from, to), { mode: 0o600 });
	};
	if (engine.id === 'dexed') {
		patch('source/CMakeLists.txt', 'COPY_PLUGIN_AFTER_BUILD TRUE', 'COPY_PLUGIN_AFTER_BUILD FALSE');
		if (engine.target === 'mac-arm64') {
			patch('CMakeLists.txt', 'if (CMAKE_BUILD_TYPE STREQUAL "Release")\n    set(CMAKE_OSX_ARCHITECTURES',
				'if (NOT DEFINED CMAKE_OSX_ARCHITECTURES AND CMAKE_BUILD_TYPE STREQUAL "Release")\n    set(CMAKE_OSX_ARCHITECTURES');
		}
	} else {
		patch('src/CMakeLists.txt', 'include(cmake/pluginval.cmake)', '# Soundscaper builds only the instrument; upstream pluginval assumes the FX target also exists.');
		if (engine.target === 'mac-arm64') {
			const standalone = '\n  add_dependencies(${PROJECT_NAME}_Standalone ${PROJECT_NAME}-cli)';
			patch('src/surge-xt/CMakeLists.txt', `if(APPLE)${standalone}`,
				'if(APPLE AND TARGET ${PROJECT_NAME}_Standalone)' + standalone);
			// Build the native archive with the selected SDK and let CMake own its link dependency.
			patch('libs/LuaJitLib/CMakeLists.txt', 'if(APPLE AND NOT CMAKE_CROSSCOMPILING)', [
				'if(APPLE AND NOT CMAKE_CROSSCOMPILING AND CMAKE_OSX_ARCHITECTURES STREQUAL "arm64")',
				'  set(LUAJIT_SRC "${CMAKE_CURRENT_LIST_DIR}/LuaJIT/src")',
				'  find_program(SOUNDSCAPER_LUAJIT_MAKE NAMES make REQUIRED)',
				'  add_custom_target(soundscaper_luajit_arm64',
				'    COMMAND "${CMAKE_COMMAND}" -E env "MACOSX_DEPLOYMENT_TARGET=11.0"',
				'      "${SOUNDSCAPER_LUAJIT_MAKE}" -C "${LUAJIT_SRC}" -j1 BUILDMODE=static',
				'      "CC=${CMAKE_C_COMPILER}" "TARGET_FLAGS=-arch arm64 -isysroot \\"${CMAKE_OSX_SYSROOT}\\" -fvisibility=hidden" libluajit.a',
				'    BYPRODUCTS "${LUAJIT_SRC}/libluajit.a"',
				'    VERBATIM)',
				'  add_library(luajit-5.1 INTERFACE)',
				'  add_dependencies(luajit-5.1 soundscaper_luajit_arm64)',
				'  target_include_directories(luajit-5.1 INTERFACE "${LUAJIT_SRC}")',
				'  target_link_libraries(luajit-5.1 INTERFACE "${LUAJIT_SRC}/libluajit.a")',
				'elseif(APPLE AND NOT CMAKE_CROSSCOMPILING)',
			].join('\n'));
		}
		if (engine.target === 'win-x64') {
			// MSVC diagnoses mixed enum operands in the x86 callback emitter. Preserve the integer encoding.
			const callbacks = 'libs/LuaJitLib/LuaJIT/src/lj_ccallback.c';
			patch(callbacks, 'XI_MOVrib | RID_EAX', 'XI_MOVrib | (int)RID_EAX');
			patch(callbacks, 'XI_MOVri | RID_EBP', 'XI_MOVri | (int)RID_EBP');
		}
		if (engine.target === 'win-arm64') {
			// This JUCE version uses the x64 directory name for all 64-bit Windows VST3 builds.
			patch('libs/JUCE/extras/Build/CMake/JUCEUtils.cmake', 'vst3 "" x86-win x86_64-win)',
				'vst3 "" x86-win arm64-win)');
			patch('src/common/CMakeLists.txt', 'elseif(WIN32)\n  target_compile_definitions',
				'elseif(WIN32)\n  target_link_libraries(${PROJECT_NAME} PUBLIC surge::simde)\n  target_compile_definitions');
			// MSVC's C math header can define HUGE_VAL before the std overloads are declared.
			patch('libs/simde/simde/simde-math.h', '#if defined(HUGE_VAL)',
				'#if defined(_MSC_VER) && defined(__cplusplus)\n  #include <cmath>\n  #define SIMDE_MATH_HAVE_CMATH\n#elif defined(HUGE_VAL)');
			// Use the ARM64 intrinsic without bringing Win32 macros and names into JUCE headers.
			const sse = 'libs/simde/simde/x86/sse.h';
			patch(sse, '  #define NOMINMAX\n  #include <windows.h>',
				'  #define NOMINMAX\n  #if defined(_M_ARM64)\n    #include <intrin.h>\n  #else\n    #include <windows.h>\n  #endif');
			patch(sse, '  #elif defined(_MSC_VER)\n    MemoryBarrier();',
				'  #elif defined(_MSC_VER) && defined(_M_ARM64)\n    __dmb(_ARM64_BARRIER_SY);\n  #elif defined(_MSC_VER)\n    MemoryBarrier();');
			// The MSVC widening multiply intrinsic is available on x86 and x64.
			patch('src/common/dsp/oscillators/WindowOscillator.cpp', '#ifdef _MSC_VER\n    const auto c{__emulu(a, b)};',
				'#if defined(_MSC_VER) && !defined(_M_ARM64)\n    const auto c{__emulu(a, b)};');
			// The conversion replaces lane zero, which is then broadcast. Initialize the unused lanes.
			for (const name of ['ClassicOscillator', 'SampleAndHoldOscillator', 'WavetableOscillator']) {
				patch(`src/common/dsp/oscillators/${name}.cpp`, '_mm_cvtsi32_ss(lipol128, lipolui16)',
					'_mm_cvtsi32_ss(_mm_setzero_ps(), lipolui16)');
			}
			const cpu = 'libs/sst/sst-plugininfra/src/cpufeatures.cpp';
			patch(cpu, '#include "sst/plugininfra/cpufeatures.h"', '#include "sst/plugininfra/cpufeatures.h"\n#include <float.h>');
			patch(cpu, '#ifdef _WIN32\n#include <intrin.h>', '#if defined(_WIN32) && USING_X86\n#include <intrin.h>');
			patch(cpu, '#if !USING_X86\n#error "Windows only works on X86 right now"\n#endif', '');
			patch(cpu, '#elif WINDOWS\n    std::string platform = "Windows";',
				'#elif WINDOWS && defined(_M_ARM64)\n    arch = "Windows ARM64";\n#elif WINDOWS\n    std::string platform = "Windows";');
			patch(cpu, '#if defined(__arm__) || defined(__aarch64__)', '#if defined(__arm__) || defined(__aarch64__) || defined(_M_ARM64)');
			patch(cpu, '#if defined(__aarch64__)\n    uint64_t FPCR = 0;',
				'#if defined(_M_ARM64)\n    priorS = _controlfp(0, 0) & _MCW_DN;\n    _controlfp(_DN_FLUSH, _MCW_DN);\n#elif defined(__aarch64__)\n    uint64_t FPCR = 0;');
			patch(cpu, '#if defined(__aarch64__)\n    asm volatile("MSR FPCR, %0 " : : "r"(priorS));',
				'#if defined(_M_ARM64)\n    _controlfp(priorS, _MCW_DN);\n#elif defined(__aarch64__)\n    asm volatile("MSR FPCR, %0 " : : "r"(priorS));');
		}
		// SURGE_DATA_HOME arrives as UTF-8, including under Windows installations with non-ASCII paths.
		patch('src/common/SurgeStorage.cpp', 'fs::path{suppliedDataPath}', 'fs::u8path(suppliedDataPath)');
		patch('src/common/SurgeStorage.cpp', 'datapath = suppliedDataPath;', 'datapath = fs::u8path(suppliedDataPath);');
		patch('src/common/SurgeStorage.cpp', '    if (auto *c = getenv("SURGE_DATA_HOME"))\n    {\n        r = true;\n        v = c;\n    }',
			'#if defined(_WIN32)\n    if (auto *c = _wgetenv(L"SURGE_DATA_HOME"))\n    {\n        r = true;\n        auto bytes = fs::path(c).u8string();\n        v.assign(bytes.begin(), bytes.end());\n    }\n#else\n    if (auto *c = getenv("SURGE_DATA_HOME"))\n    {\n        r = true;\n        v = c;\n    }\n#endif');
	}
	if (engine.target === 'mac-arm64') {
		const windowing = 'libs/JUCE/modules/juce_gui_basics/native/juce_Windowing_mac.mm';
		const snapshot = 'static Image createNSWindowSnapshot (NSWindow* nsWindow)';
		const entry = 'Image createSnapshotOfNativeWindow (void* nativeWindowHandle)';
		// The macOS 15 SDK removes the legacy CoreGraphics window snapshot API.
		// Capture the plugin window's own content through AppKit on newer SDKs.
		patch(windowing, snapshot, `#if defined (MAC_OS_VERSION_15_0) && MAC_OS_X_VERSION_MAX_ALLOWED >= MAC_OS_VERSION_15_0
${snapshot}
{
    JUCE_AUTORELEASEPOOL
    {
        NSView* content = [nsWindow contentView];
        const auto bounds = [content bounds];
        if (NSIsEmptyRect (bounds))
            return {};

        auto* bitmap = [content bitmapImageRepForCachingDisplayInRect: bounds];
        if (bitmap == nil)
            return {};

        [content cacheDisplayInRect: bounds toBitmapImageRep: bitmap];
        Image image (Image::ARGB, (int) [bitmap pixelsWide], (int) [bitmap pixelsHigh], true);
        CGContextDrawImage (juce_getImageContext (image),
                            CGRectMake (0, 0, [bitmap pixelsWide], [bitmap pixelsHigh]), [bitmap CGImage]);
        return image;
    }
}
#else
${snapshot}`);
		patch(windowing, entry, `#endif\n\n${entry}`);
	}
}

function absolute(value: string | undefined): string {
	if (typeof value !== 'string' || !isAbsolute(value) || resolve(value) !== value || value.includes('\0')) throw new TypeError('A native instrument build path must be absolute and normalized.');
	return value;
}
