import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '.local/**',
      'artifacts/**',
      'tmp/**',
      'coverage/**',
      'miniprogram/miniprogram_npm/**',
      'miniprogram/**/*.js',
    ],
  },
  {
    files: ['**/*.js'],
    ...js.configs.recommended,
    languageOptions: {
      globals: globals.node,
    },
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['miniprogram/**/*.test.ts'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './miniprogram/tsconfig.test.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  prettier,
);
