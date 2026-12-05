/* SPDX-License-Identifier: AGPL-3.0-only */

/** Run a synchronous source entry point against the same host as its generated JSX. */
export function withMotionAeHostGlobals(globals: Readonly<Record<string, unknown>>, run: () => void): void {
	const previous = new Map<string, PropertyDescriptor | undefined>();
	try {
		for (const [name, value] of Object.entries(globals)) {
			previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
			Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
		}
		run();
	} finally {
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
	}
}
