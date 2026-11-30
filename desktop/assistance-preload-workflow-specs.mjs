/* SPDX-License-Identifier: AGPL-3.0-only */

export const ASSISTANCE_WORKFLOW_SPECS = Object.freeze({
	'transcribe-captions': [
		['detect-speech', true, ['audio'], ['voice-activity'], ['vad']],
		['recognize-speech', true, ['audio', 'voice-activity'], ['transcript'], ['speech-recognizer']],
		['align-words', false, ['audio', 'transcript'], ['word-alignment'], ['alignment']],
		['assemble-captions', true, ['transcript', '?word-alignment'], ['captions'], []],
	],
	'clean-filler-silence': [
		['detect-speech', true, ['audio'], ['voice-activity'], ['vad']],
		['recognize-speech', false, ['audio', 'voice-activity'], ['transcript'], ['speech-recognizer']],
		['propose-cleanup', true, ['voice-activity', '?transcript'], ['cleanup-proposals'], []],
	],
	'identify-speakers': [
		['diarize-speakers', true, ['audio'], ['speaker-turns'], ['diarizer', 'speaker-embedding']],
		['attribute-speakers', true, ['transcript', 'speaker-turns'], ['attributed-transcript'], []],
	],
	'enhance-dialogue': [['enhance-dialogue', true, ['audio'], ['enhanced-audio'], ['enhancer']]],
	'reduce-reverb': [['reduce-reverb', true, ['audio'], ['dereverberated-audio'], ['dereverberator']]],
	'separate-dialogue-music-effects': [
		['separate-sources', true, ['audio'], ['dialogue', 'music', 'effects'], ['separator']],
	],
	'mark-reactions': [
		['tag-reactions', true, ['audio'], ['audio-tags'], ['audio-tagger']],
		['merge-reaction-ranges', true, ['audio-tags'], ['reaction-ranges'], []],
	],
	'index-transcript': [
		['chunk-transcript', true, ['transcript'], ['text-chunks'], []],
		['embed-transcript', true, ['text-chunks'], ['embeddings'], ['text-embedder']],
		['publish-transcript-index', true, ['text-chunks', 'embeddings'], ['transcript-index'], []],
	],
	'detect-beats-tempo': [
		['track-beats', true, ['audio'], ['beat-grid'], ['beat-tracker']],
		['propose-tempo-map', true, ['beat-grid'], ['beat-labels', 'tempo-map-diff'], []],
	],
	'mark-cuts': [
		['detect-shots', true, ['video'], ['shot-boundaries'], ['?accurate-shot-detector']],
		['normalize-cuts', true, ['shot-boundaries'], ['cut-proposals'], []],
	],
	'index-video': [
		['detect-shots', true, ['video'], ['shot-boundaries'], ['?accurate-shot-detector']],
		['sample-shot-frames', true, ['video', 'video-authority', 'shot-boundaries'], ['frame-pack'], []],
		['embed-visuals', true, ['frame-pack'], ['visual-embeddings'], ['visual-embedder']],
		['recognize-text', false, ['frame-pack'], ['recognized-text'], ['text-detector', 'text-recognizer']],
		['publish-video-index', true, ['visual-embeddings', '?recognized-text'], ['video-index'], []],
	],
	reframe: [
		['detect-subjects', true, ['frame-pack'], ['subject-tracks'], ['face-detector', 'object-detector']],
		['detect-saliency', true, ['frame-pack'], ['saliency-map'], ['saliency-detector']],
		['track-subjects', true, ['subject-tracks'], ['tracked-subjects'], []],
		['plan-crops', true, ['tracked-subjects', 'saliency-map'], ['reframe-path'], []],
	],
	'make-highlights': [
		['detect-highlight-shots', true, ['video'], ['shot-boundaries'], []],
		['tag-highlight-reactions', false, ['audio'], ['audio-tags'], ['audio-tagger']],
		[
			'gather-signals',
			true,
			['video', '?audio', '?transcript', '?shot-boundaries', '?audio-tags', '?reaction-ranges', '?embeddings'],
			['highlight-signals'],
			[],
		],
		['rank-highlights', true, ['highlight-signals'], ['highlight-candidates'], []],
		['rerank-editorial', false, ['highlight-candidates'], ['editorial-proposal'], ['editorial-generator']],
		['assemble-highlights', true, ['highlight-candidates', '?editorial-proposal'], ['highlight-proposals'], []],
	],
	'generate-editorial-text': [
		['generate-editorial-text', true, ['editorial-context'], ['editorial-proposal'], ['editorial-generator']],
	],
});

export const ASSISTANCE_ADVANCED_WORKFLOW_SPECS = Object.freeze({
	'voice-activity-detection': [['audio'], ['voice-activity'], ['model']],
	'speech-recognition': [['audio', '?voice-activity'], ['transcript'], ['model']],
	'word-alignment': [['audio', 'transcript'], ['word-alignment'], ['model']],
	'speaker-diarization': [['audio'], ['speaker-turns'], ['diarizer', 'speaker-embedding']],
	'speech-enhancement': [['audio'], ['enhanced-audio'], ['model']],
	dereverberation: [['audio'], ['dereverberated-audio'], ['model']],
	'source-separation': [['audio'], ['dialogue', 'music', 'effects'], ['model']],
	'audio-tagging': [['audio'], ['audio-tags'], ['model']],
	'beat-tracking': [['audio'], ['beat-grid'], ['model']],
	'music-transcription': [['audio'], ['midi-notes'], ['model']],
	'text-embedding': [['?transcript', '?text'], ['embeddings'], ['model']],
	'image-text-embedding': [['?frame-pack', '?text'], ['embeddings'], ['model']],
	'optical-character-recognition': [['frame-pack'], ['recognized-text'], ['model']],
	'shot-detection': [['?video', '?frame-pack'], ['shot-boundaries'], ['?model']],
	'subject-detection': [['frame-pack'], ['subject-tracks'], ['face-detector', 'object-detector']],
	'saliency-detection': [['frame-pack'], ['saliency-map'], ['model']],
	'editorial-generation': [['editorial-context'], ['editorial-proposal'], ['model']],
});
