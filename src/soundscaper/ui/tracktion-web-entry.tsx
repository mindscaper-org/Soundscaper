/* SPDX-License-Identifier: AGPL-3.0-only */

import { createRoot } from 'react-dom/client';

import { createTracktionWebBridge } from '../tracktion-web-bridge.ts';
import { TracktionEditor } from './TracktionEditor.tsx';
import './tracktion-editor.css';

const element = document.getElementById('root');
if (!element) throw new Error('The Soundscaper editor root is missing.');
const bridge = createTracktionWebBridge(() => new Worker('/tracktion/tracktion-project-worker.js'));
createRoot(element).render(<TracktionEditor bridge={bridge} />);
