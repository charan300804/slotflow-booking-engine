import js from '@eslint/js';
import importPlugin from 'eslint-plugin-import';
import tseslint from 'typescript-eslint';

const tsTypeCheckedConfigs = tseslint.configs.recommendedTypeChecked.map((cfg) => ({
  ...cfg,
  files: ['**/*.ts'],
}));

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'web/**', 'eslint.config.mjs'],
  },
  js.configs.recommended,
  ...tsTypeCheckedConfigs,
  {
    files: ['**/*.ts'],
    plugins: {
      import: importPlugin,
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      'import/resolver': {
        typescript: {
          project: './tsconfig.json',
        },
      },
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
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
      'import/no-cycle': ['error', { maxDepth: Infinity }],
      'import/no-restricted-paths': [
        'error',
        {
          zones: [
            // Layer 0 (core) MUST NOT import from any module or app entrypoint
            {
              target: './src/core',
              from: './src/modules',
              message: 'DAG violation: Layer 0 (src/core) cannot import from src/modules.',
            },
            // Layer 1 (audit, notifications) can only import core
            {
              target: './src/modules/audit',
              from: './src/modules/!(audit)/**',
              message: 'DAG violation: Layer 1 (audit) can only import from src/core.',
            },
            {
              target: './src/modules/notifications',
              from: './src/modules/!(notifications)/**',
              message: 'DAG violation: Layer 1 (notifications) can only import from src/core.',
            },
            // Layer 2 (identity) -> core, audit, notifications
            {
              target: './src/modules/identity',
              from: './src/modules/@(tenants|catalog|availability|booking|payments|realtime|analytics)/**',
              message: 'DAG violation: Layer 2 (identity) cannot import higher layers.',
            },
            // Layer 3 (tenants) -> core, audit, notifications, identity
            {
              target: './src/modules/tenants',
              from: './src/modules/@(catalog|availability|booking|payments|realtime|analytics)/**',
              message: 'DAG violation: Layer 3 (tenants) cannot import higher layers.',
            },
            // Layer 4 (catalog) -> up to tenants
            {
              target: './src/modules/catalog',
              from: './src/modules/@(availability|booking|payments|realtime|analytics)/**',
              message: 'DAG violation: Layer 4 (catalog) cannot import higher layers.',
            },
            // Layer 5 (availability) -> up to catalog
            {
              target: './src/modules/availability',
              from: './src/modules/@(booking|payments|realtime|analytics)/**',
              message: 'DAG violation: Layer 5 (availability) cannot import higher layers.',
            },
            // Layer 6 (booking) MUST NOT import payments, realtime, or analytics
            {
              target: './src/modules/booking',
              from: './src/modules/@(payments|realtime|analytics)/**',
              message:
                'DAG violation: Layer 6 (booking) cannot import payments, realtime, or analytics.',
            },
            // Layer 7 (payments) MUST NOT import realtime or analytics
            {
              target: './src/modules/payments',
              from: './src/modules/@(realtime|analytics)/**',
              message: 'DAG violation: Layer 7 (payments) cannot import realtime or analytics.',
            },
            // Layer 8 (realtime & analytics) MUST NOT import each other or payments (for realtime)
            {
              target: './src/modules/realtime',
              from: './src/modules/@(payments|analytics)/**',
              message: 'DAG violation: Layer 8 (realtime) cannot import payments or analytics.',
            },
            {
              target: './src/modules/analytics',
              from: './src/modules/realtime/**',
              message: 'DAG violation: Layer 8 (analytics) cannot import realtime.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['jest.config.ts', 'scripts/**/*.ts', 'tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },
);
