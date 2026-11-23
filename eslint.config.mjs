import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import prettier from 'eslint-config-prettier'
import globals from 'globals'

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/out/**',
      '**/.vite/**',
      '.venv/**',
      'prototype/**',
      'spikes/**',
      'packages/api-client/src/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        // allowDefaultProject covers tooling configs that deliberately sit
        // outside every tsconfig's `include`: a vitest config lives beside
        // package.json, not under src/, and adding it to the build would
        // break rootDir and emit it into dist.
        projectService: {
          // No '**': typescript-eslint rejects it, because a wide glob
          // drags half the repo into the default project and linting
          // slows to a crawl.
          allowDefaultProject: [
            '*.config.ts',
            'packages/*/*.config.ts',
            'apps/*/*.config.ts',
            // electron-builder picks its config up by this exact name, so it
            // cannot be called `*.config.ts` like the others.
            'apps/*/electron-builder.ts',
          ],
        },
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.es2023 },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },

  // Browser-side code: the portal and the Electron renderer.
  {
    files: [
      'apps/web/**/*.{ts,tsx}',
      'apps/examiner/src/renderer/**/*.{ts,tsx}',
      'packages/ui/**/*.{ts,tsx}',
    ],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },

  // Electron main and preload run in Node.
  {
    files: ['apps/examiner/src/main/**/*.ts', 'apps/examiner/src/preload/**/*.ts'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  // Config files and build scripts sit outside every tsconfig, so type-aware
  // rules cannot run on them. apps/*/scripts holds launchers that have to be
  // plain Node — they run before the app is built — and infra/scripts holds
  // repo tooling, which runs before anything is installed at all.
  {
    files: [
      '**/*.config.{js,mjs,cjs,ts,mts}',
      'apps/*/electron-builder.ts',
      '*.{js,mjs,cjs}',
      'apps/*/scripts/*.{mjs,cjs}',
      'infra/scripts/*.{mjs,cjs}',
    ],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      // A .cjs file in this list is CommonJS on purpose, not by accident:
      // Electron never resolves `app.whenReady()` in an ESM main script, so
      // scripts/make-icon.cjs has to use require. Forbidding it there would
      // only invite somebody to "fix" it back into a script that exits 0
      // having silently done nothing.
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  prettier,
)
