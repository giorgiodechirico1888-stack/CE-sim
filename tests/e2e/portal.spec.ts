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

test('人工呼吸器: 波形と測定値が動き、設定変更・不正値の拒否・回路開放のアラームが画面に出る', async ({ page }) => {
  await page.goto('/');
  const nums = page.locator('#vent-numerics'), alarms = page.locator('#vent-alarms');
  const value = (label: string) => nums.locator(`dt:text-is("${label}") + dd`);
  await expect(value('呼気一回換気量 VTe')).toHaveText(/^(49|50)\d mL$/);
  await expect(alarms).toHaveText('アラームなし');
  const wave = () => page.locator('#vent-waves').evaluate((c) => (c as HTMLCanvasElement).toDataURL());
  const before = await wave();
  await expect.poll(wave).not.toBe(before);

  // 不正値は拒否し、項目名つきで理由を出す
  const peep = page.getByLabel('PEEP [cmH2O]', { exact: true }), apply = page.getByRole('button', { name: '設定を適用' });
  await peep.fill('60');
  await apply.click();
  await expect(page.getByRole('alert')).toContainText('PEEP [cmH2O]: 60 は 0〜50 の範囲外');
  await peep.fill('5');

  // 吸気流量は「送気の決め方」を切り替えたときだけ設定でき、設定が換気に反映される
  await expect(page.getByLabel('吸気流量 [L/min]')).toBeHidden();
  await page.getByLabel('送気の決め方').selectOption('flow');
  await page.getByLabel('吸気流量 [L/min]').fill('60');
  await page.getByLabel('一回換気量 VT [mL]').fill('400');
  await apply.click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(value('呼気一回換気量 VTe')).toHaveText(/^(39|40)\d mL$/, { timeout: 15_000 });

  await page.getByRole('button', { name: '回路を開放' }).click();
  await expect(alarms).toContainText('回路開放');
  await expect(value('EtCO2')).toHaveText('0 mmHg');
  await expect(value('最高気道内圧 PIP')).toHaveText('– cmH2O');
  await expect(value('呼気一回換気量 VTe')).toHaveText('– mL');
  await page.getByRole('button', { name: '回路を接続' }).click();
  await expect(alarms).not.toContainText('回路開放');
  await expect(value('呼気一回換気量 VTe')).toHaveText(/^\d+ mL$/, { timeout: 15_000 });
});

test('PSV: 選ぶと自発呼吸が入り支えられる。自発呼吸を止めるとバックアップに移り、再開すると戻る', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  const alarms = page.locator('#vent-alarms'), effort = page.getByLabel(/自発呼吸の吸気努力/);
  await expect(page.getByText('バックアップ換気用').first()).toBeHidden();
  await page.getByLabel('換気モード').selectOption('PSV');
  await expect(page.getByText('バックアップ換気用')).toHaveCount(3);
  await expect(page.getByText('バックアップ換気用').first()).toBeVisible();
  await page.getByLabel('無呼吸時間 [s]').fill('5');
  await page.getByRole('button', { name: '設定を適用' }).click();
  await expect(effort).toHaveValue('6');
  await page.waitForTimeout(7_000); // 無呼吸時間 5 s を超えてもバックアップに入らない
  await expect(alarms).not.toContainText('バックアップ');
  await effort.fill('0');
  await effort.blur();
  await expect(alarms).toContainText('バックアップ換気中', { timeout: 15_000 });
  await effort.fill('6');
  await effort.blur();
  await expect(alarms).not.toContainText('バックアップ', { timeout: 20_000 });
});
