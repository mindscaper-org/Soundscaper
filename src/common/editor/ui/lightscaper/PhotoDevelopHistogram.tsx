/* SPDX-License-Identifier: AGPL-3.0-only */

import { memo } from 'react';
import type { PixelFrameHistogramV1 } from '../../imaging/pixel-frame-histogram-v1.ts';
import type { PhotoDevelopCopyV1 } from '../../../i18n/lightscaper-develop-copy.ts';

/** Preview controls can move while the published histogram stays the same. */
export default memo(function PhotoDevelopHistogram({ value, label, messages, locale }: Readonly<{
	value: PixelFrameHistogramV1; label: string; messages: PhotoDevelopCopyV1; locale: string;
}>) {
	const maximum = Math.max(1, ...value.bins.red, ...value.bins.green, ...value.bins.blue), number = new Intl.NumberFormat(locale);
	return <div className="lightscaper-develop-histogram"><svg viewBox="0 0 255 100" role="img" aria-label={`${messages.histogram}: ${label}`}>
		{(['red', 'green', 'blue'] as const).map(channel => <polyline key={channel} fill="none" stroke={channel}
			points={value.bins[channel].map((count, index) => `${index},${100 - count / maximum * 100}`).join(' ')} />)}
	</svg><dl><dt>{messages.samples}</dt><dd>{number.format(value.sampledPixels)}</dd><dt>{messages.low}</dt><dd>{number.format(value.lowClippedPixels)}</dd>
		<dt>{messages.high}</dt><dd>{number.format(value.highClippedPixels)}</dd></dl></div>;
});
