/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // サブパス配信・file 配布でもアセットを解決するため
  build: { outDir: 'dist', sourcemap: true },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // 生理・機器のテストは模擬時間を数分〜1 時間ぶん回すので、1 件が数秒かかる。
    // 既定の 5 秒だと、遅い CI で中身に関係なく時間切れになる（期待値は緩めない）
    testTimeout: 30_000,
  },
});
