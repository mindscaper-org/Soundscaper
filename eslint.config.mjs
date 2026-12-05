import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

import { AUDIO_TEST_LINT_GLOBS, TEST_FIXTURE_LINT_GLOBS } from './scripts/lib/lint-shards.mjs';

const checkedJavascriptProject = './config/typescript/tsconfig.javascript.json';
const checkedJavascriptFiles = JSON.parse(
	readFileSync(new URL(checkedJavascriptProject, import.meta.url), 'utf8'),
).files.map((file) => posix.join(posix.dirname(checkedJavascriptProject), file));

const runtimeGlobals = {
	...globals.browser,
	...globals.node,
	...globals.serviceworker,
	...globals.worker,
	__SCAPE_PRODUCT__: 'readonly',
	__SCAPE_DESKTOP_RENDERER__: 'readonly',
};

export default tseslint.config(
	{
		ignores: [
			'**/.astro/**',
			'.claude/worktrees/**',
			'.desktop-build/**',
			'.wrangler/**',
			'coverage/**',
			'**/dist/**',
			'functions/worker-configuration.d.ts',
			'node_modules/**',
			'playwright-report/**',
			'release/**',
			'src/common/editor/**/native/**',
			'test-results/**',
			'vendor/**',
		],
	},
	{
		...js.configs.recommended,
		files: ['**/*.{js,jsx,mjs,cjs,cts,mts,ts,tsx}'],
		languageOptions: {
			ecmaVersion: 'latest',
			globals: runtimeGlobals,
			parserOptions: {
				ecmaFeatures: { jsx: true },
			},
			sourceType: 'module',
		},
		rules: {
			...js.configs.recommended.rules,
			'no-empty': ['error', { allowEmptyCatch: true }],
			'no-unused-vars': ['error', {
				argsIgnorePattern: '^_',
				caughtErrors: 'all',
				caughtErrorsIgnorePattern: '^_',
				ignoreRestSiblings: true,
				varsIgnorePattern: '^_',
			}],
		},
	},
	{
		files: ['**/*.cjs'],
		languageOptions: { sourceType: 'commonjs' },
	},
	{
		files: checkedJavascriptFiles,
		languageOptions: {
			globals: runtimeGlobals,
			parser: tseslint.parser,
			parserOptions: {
				ecmaFeatures: { jsx: true },
				project: [checkedJavascriptProject],
				tsconfigRootDir: import.meta.dirname,
			},
		},
		plugins: { '@typescript-eslint': tseslint.plugin },
		rules: {
			'@typescript-eslint/no-floating-promises': 'error',
			'@typescript-eslint/no-misused-promises': 'error',
		},
	},
	...tseslint.configs.recommended.map((config) => ({
		...config,
		files: ['**/*.{cts,mts,ts,tsx}'],
		languageOptions: {
			...config.languageOptions,
			globals: runtimeGlobals,
			parserOptions: {
				...config.languageOptions?.parserOptions,
				ecmaFeatures: { jsx: true },
				project: [
					'./tsconfig.json',
					'./config/typescript/tsconfig.tests.remaining.json',
					'./tsconfig.browser-tests.json',
					'./config/typescript/tsconfig.tooling.json',
					'./handbook/tsconfig.json',
					'./handbook/tsconfig.tooling.json',
				],
				tsconfigRootDir: import.meta.dirname,
			},
		},
	})),
	{
		// Use fixtures as TypeScript roots when lint checks them directly.
		files: TEST_FIXTURE_LINT_GLOBS,
		languageOptions: {
			parserOptions: { project: ['./config/typescript/tsconfig.lint-test-fixtures.json'] },
		},
	},
	{
		// Match the audio roots in the TypeScript CLI split.
		files: AUDIO_TEST_LINT_GLOBS,
		languageOptions: {
			parserOptions: { project: ['./config/typescript/tsconfig.tests.audio.json'] },
		},
	},
	{
		files: ['**/*.{cts,mts,ts,tsx}'],
		rules: {
			'@typescript-eslint/no-floating-promises': ['error', {
				allowForKnownSafeCalls: [{ from: 'package', name: 'test', package: 'node:test' }],
			}],
			'@typescript-eslint/no-misused-promises': 'error',
			'@typescript-eslint/no-unused-vars': ['error', {
				argsIgnorePattern: '^_',
				caughtErrors: 'all',
				caughtErrorsIgnorePattern: '^_',
				ignoreRestSiblings: true,
				varsIgnorePattern: '^_',
			}],
		},
	},
	{
		files: ['**/*.{jsx,tsx}'],
		plugins: {
			'react-hooks': reactHooks,
		},
		rules: {
			'react-hooks/exhaustive-deps': 'error',
			'react-hooks/rules-of-hooks': 'error',
		},
	},
	{
		files: ['src/common/editor/ui/**/*.{js,jsx,ts,tsx}'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector: 'JSXAttribute[name.name=/^(aria-label|aria-description|title|placeholder)$/] > Literal[value=/[A-Za-z]/]',
					message: 'User-visible and accessible text must come from the localization catalog.',
				},
				{
					selector: 'JSXElement > JSXText[value=/[A-Za-z]/]',
					message: 'User-visible JSX text must come from the localization catalog.',
				},
				{
					selector: "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(setAttribute|removeAttribute|appendChild|insertBefore|replaceChildren)$/]",
					message: 'Wrap vendor DOM adaptation in a typed adapter component instead of mutating it from feature code.',
				},
			],
		},
	},
);
