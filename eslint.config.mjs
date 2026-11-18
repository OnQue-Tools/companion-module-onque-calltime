import { generateEslintConfig } from '@companion-module/tools/eslint/config.mjs'

const baseConfig = await generateEslintConfig({})

export default [
	...baseConfig,
	{
		// This module is written as ES modules ("type": "module" in package.json)
		files: ['**/*.js'],
		languageOptions: {
			sourceType: 'module',
		},
	},
]
