// @ts-check

// Keep the Photo package on its own verified stage and resource closure.
if (process.env.SCAPE_PRODUCT === 'lightscaper') {
	module.exports = require('../../electron-builder.lightscaper.config.cjs');
} else {
	const professionalNativePayloadManifest = require('../soundscaper-professional-native-payload-manifest.json');

	const productId = resolveDesktopProductId(process.env.SCAPE_PRODUCT);
	const framescaper = productId === 'framescaper';
	const motionscaper = productId === 'motionscaper';
	const productName = { soundscaper: 'Soundscaper', framescaper: 'Framescaper', motionscaper: 'Motionscaper' }[productId];
	const releaseMetadata = require('../../scripts/lib/product-release-lines.mjs').resolveProductDesktopMetadata(productId);
	const releaseName = releaseMetadata.applicationVersion;
	const artifactPrefix = motionscaper ? `${productName}-${releaseName}` : releaseName;
	// Development builds use ad-hoc seals; credentialed release jobs explicitly
	// select a Developer ID identity and require notarization.
	const signing = require('../../scripts/lib/desktop-signing-config.cjs').desktopSigningConfig();
	const macSigningIdentity = signing.mac.identity;
	const macEntitlements = motionscaper ? 'desktop/motionscaper-entitlements.mac.plist' : framescaper
		? 'desktop/framescaper-entitlements.mac.plist'
		: 'desktop/soundscaper-entitlements.mac.plist';
	// These payloads are sealed before their exact digests enter the stage
	// manifest. The release signing hook repins its verified stage before ASAR
	// assembly; electron-builder must not sign those runtime bytes a second time.
	const macPreAuthenticatedRuntimePayload = [
		'/Contents/Resources/runtime/(?:',
		'fdk-aac/fdk-aac-tool|sndfile/sndfile-tool|',
		'native/soundscaper-os-audio-codec/mac-arm64/soundscaper_os_audio_codec\\.node',
		'|',
		`${regexEscape(professionalNativePayloadManifest.staging.runtimePrefix)}/mac-arm64(?:/.*)?`,
		')$',
	].join('');
	// Keep pinned notice bytes as resources sealed by the outer app signature.
	const macProfessionalNativeNotices = '/Contents/Resources/licenses/professional-native/';

	/** @type {import('electron-builder').Configuration} */
	module.exports = {
		forceCodeSigning: signing.forceCodeSigning,
		appId: `org.${productId}.desktop`,
		productName,
		artifactName: `${artifactPrefix}-\${os}-\${arch}.\${ext}`,
		...(releaseMetadata.packageVersion === undefined ? {} : {
			buildVersion: releaseMetadata.packageVersion,
			extraMetadata: { version: releaseMetadata.packageVersion, releaseVersion: releaseName },
		}),
		compression: 'maximum',
		asar: true,
		// Stock Electron enables proprietary codecs in its Chromium FFmpeg library.
		// Replace it with Electron's matching alternate release asset before code sealing;
		// this framework library is not a Soundscaper codec-provider tier.
		downloadAlternateFFmpeg: true,
		npmRebuild: false,
		beforePack: motionscaper ? './scripts/motionscaper-desktop-before-pack.mjs' : './scripts/desktop-before-pack.mjs',
		afterPack: motionscaper ? './scripts/motionscaper-desktop-after-pack.mjs' : './scripts/desktop-after-pack.mjs',
		afterSign: './scripts/desktop-after-sign.mjs',
		afterAllArtifactBuild: './scripts/desktop-after-all-artifact-build.mjs',
		msiProjectCreated: './scripts/desktop-msi-project.mjs',
		directories: {
			app: '.desktop-build/app',
			buildResources: '.desktop-build/icons',
			output: 'release/desktop',
		},
		files: [
			'desktop/**/*',
			'config/*.json',
			'package.json',
			'!node_modules/**/*',
			'!desktop/**/*.test.*',
		],
		extraResources: [
			{ from: 'desktop/policies', to: 'policies', filter: [`${productId}.admx`, `en-US/${productId}.adml`] },
			{ from: '.desktop-build/renderer', to: 'renderer' },
			{ from: '.desktop-build/runtime', to: 'runtime' },
			{ from: 'LICENSE', to: 'licenses/Soundscaper-AGPL-3.0.txt' },
			{ from: '.desktop-build/licenses', to: 'licenses' },
			{ from: 'LICENSES', to: 'licenses/LICENSES' },
		],
		fileAssociations: [
			{
				// Each build claims its own suffix plus the legacy one. Neither app
				// claims `.liscape`, which Lightscaper will register for itself.
				ext: { soundscaper: 'sscape', framescaper: 'fscape', motionscaper: 'mscape' }[productId],
				name: `${productName} Project`,
				description: `${productName} project`,
				mimeType: 'application/vnd.soundscaper.scape+zip',
				role: 'Editor',
			},
			{
				ext: 'scape',
				name: 'Scape Project',
				description: 'Scape project',
				mimeType: 'application/vnd.soundscaper.scape+zip',
				role: 'Editor',
			},
			...(productId === 'soundscaper' ? [{
				ext: ['aup3', 'aup4'],
				// Named for what it is: 'Soundscaper Project' now belongs to `.sscape`.
				name: 'Audacity Project',
				description: 'Audacity project',
				mimeType: 'application/x-audacity-project',
				role: 'Editor',
			}] : []),
		],
		win: {
			...signing.win,
			// Each standalone helper is authenticated against its staged executable bytes.
			signExts: motionscaper ? ['!motionscaper-media-host.exe'] : ['!fdk-aac-tool.exe', '!sndfile-tool.exe'],
			extraResources: [{ from: 'desktop/installer/windows-ffmpeg-install.ps1', to: 'installer/windows-ffmpeg-install.ps1' }],
			icon: '.desktop-build/icons/icon.ico',
			target: ['nsis', 'zip', 'msi'],
		},
		msi: {
			perMachine: true,
			oneClick: true,
			runAfterFinish: false,
			createDesktopShortcut: false,
			createStartMenuShortcut: true,
			upgradeCode: framescaper ? '1dcfd415-9a4d-5e4d-b5aa-9d9c66854660' : 'dc59358f-8c71-537e-9bdf-f565ac2be491',
			warningsAsErrors: true,
		},
		nsis: {
			include: 'desktop/installer/windows-ffmpeg.nsh',
			oneClick: false,
			perMachine: true,
			allowElevation: true,
			allowToChangeInstallationDirectory: true,
			createDesktopShortcut: true,
			createStartMenuShortcut: true,
			deleteAppDataOnUninstall: false,
		},
		mac: {
			notarize: signing.mac.notarize,
			icon: '.desktop-build/icons/icon.png',
			identity: macSigningIdentity,
			// Ad-hoc signatures have no Team ID; hardened library validation would
			// reject the bundled Electron framework before the application can start.
			hardenedRuntime: signing.mac.notarize,
			entitlements: macEntitlements,
			entitlementsInherit: macEntitlements,
			signIgnore: `${signing.mac.notarize ? '/Contents/Resources/runtime/' : motionscaper
				? '/Contents/Resources/runtime/motionscaper-media-host/motionscaper-media-host$' : macPreAuthenticatedRuntimePayload}|${macProfessionalNativeNotices}`,
			gatekeeperAssess: false,
			category: productId === 'soundscaper' ? 'public.app-category.music' : 'public.app-category.video',
			// The after-all hook builds the PKG with optional components from this same sealed app.
			target: ['dmg'],
			extendInfo: motionscaper ? {} : framescaper ? {
				NSCameraUsageDescription: 'Framescaper accesses the camera only when you choose a camera capture source.',
				NSMicrophoneUsageDescription: 'Framescaper records microphone audio only when you choose a microphone capture source.',
				NSAudioCaptureUsageDescription: 'Framescaper records system audio only when you explicitly include it with a screen capture.',
			} : {
				NSMicrophoneUsageDescription: 'Soundscaper records audio only when you start recording.',
			},
		},
		dmg: {
			// DMG titles expand ${arch} to a suffix that already includes its hyphen.
			title: `${releaseName}\${arch}`,
			sign: signing.mac.notarize,
			artifactName: `${artifactPrefix}-mac-\${arch}.\${ext}`,
		},
		linux: {
			icon: '.desktop-build/icons/linux',
			executableName: productId,
			syncDesktopName: true,
			category: productId === 'soundscaper' ? 'AudioVideo;Audio' : 'AudioVideo;Video',
			synopsis: motionscaper ? 'Local-first motion graphics and compositing' : framescaper ? 'Local-first video editor' : 'Local-first multitrack audio editor',
			description: motionscaper ? 'Motionscaper is a local-first motion graphics and compositing program.' : framescaper
				? 'Framescaper is a local-first video editor with offline project and media export support.'
				: 'Soundscaper is a local-first multitrack audio editor with offline project and media export support.',
			maintainer: 'Mindscaper',
			target: ['AppImage', 'deb'],
		},
		appImage: {
			artifactName: `${artifactPrefix}-linux-\${arch}.\${ext}`,
		},
		deb: {
			artifactName: `${artifactPrefix}-linux-\${arch}.\${ext}`,
			recommends: ['ffmpeg'],
		},
		publish: null,
	};

	/** @param {string} value */
	function regexEscape(value) {
		return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
	}

	/**
	 * @param {string | undefined} value
	 * @returns {'soundscaper' | 'framescaper' | 'motionscaper'}
	 */
	function resolveDesktopProductId(value) {
		const requested = value === undefined ? 'soundscaper' : value;
		if (requested !== 'soundscaper' && requested !== 'framescaper' && requested !== 'motionscaper') {
			throw new Error(
				`SCAPE_PRODUCT must be soundscaper, framescaper, or motionscaper; received ${JSON.stringify(value)}.`,
			);
		}
		return requested;
	}
}
