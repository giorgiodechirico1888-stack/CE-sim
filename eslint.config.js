// @ts-check
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// CLAUDE.md 不変条件 1: エンジンは決定論的・DOM 非依存
const ENGINE_FORBIDDEN_GLOBALS = [
  'window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'indexedDB',
  'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'fetch', 'alert',
  'HTMLElement', 'HTMLCanvasElement', 'CanvasRenderingContext2D', 'Element', 'Node', 'Event',
].map((name) => ({ name, message: 'エンジン層は純 TS です。DOM/ブラウザ API を使わないでください（CLAUDE.md 不変条件 1）。' }));

const ENGINE_FORBIDDEN_PROPERTIES = [
  { object: 'Math', property: 'random', message: '乱数は注入された PRNG を使ってください（決定論）。' },
  { object: 'Date', property: 'now', message: '時刻は注入された clock を使ってください（決定論）。' },
];

export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'node_modules/', 'playwright-report/', 'test-results/'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ['**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['*.config.{js,ts}', 'tests/**/*.ts', 'tools/**/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ['src/core/**/*.ts', 'src/devices/*/engine/**/*.ts'],
    languageOptions: { globals: { ...globals.es2022 } },
    rules: {
      'no-restricted-globals': ['error', ...ENGINE_FORBIDDEN_GLOBALS],
      'no-restricted-properties': ['error', ...ENGINE_FORBIDDEN_PROPERTIES],
      'no-restricted-syntax': ['error', { selector: 'NewExpression[callee.name="Date"]', message: '時刻は注入された clock を使ってください（決定論）。' }],
      'no-restricted-imports': ['error', { patterns: [{ group: ['**/portal/**', '**/learning/**', '**/ai/**', '**/ui/**'], message: 'エンジン層は UI・学習層・AI 層に依存できません。' }] }],
    },
  },
  // CLAUDE.md 不変条件 2: AI 層は計算層に触れない
  {
    files: ['src/ai/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: ['**/core/**', '**/devices/**'], message: 'AI 層は core/devices を import できません（CLAUDE.md 不変条件 2）。' }] }],
    },
  },
  // テストの skip / only で CI を通さない
  {
    files: ['tests/**/*.ts'],
    rules: {
      'no-restricted-syntax': ['error', { selector: 'MemberExpression[property.name=/^(skip|only|todo|fixme)$/][object.name=/^(it|test|describe)$/]', message: 'skip/only/todo/fixme は禁止です（CLAUDE.md）。' }],
    },
  },
);
