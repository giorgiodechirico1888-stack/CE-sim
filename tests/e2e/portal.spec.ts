import { expect, test } from '@playwright/test';

test('ポータルが起動し、レジストリの機器とシナリオを表示する', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'CE-sim 統合医療機器シミュレータ' })).toBeVisible();
  await expect(page.getByText('教育用モデルです')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'ventilator', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'monitor', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'ards-peep-titration' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0); // レジストリ検証エラーなし
  expect(consoleErrors).toEqual([]);
});
