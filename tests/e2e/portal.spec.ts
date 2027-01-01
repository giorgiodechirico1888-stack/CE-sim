import { expect, test, type Page } from '@playwright/test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';

const checkLearningEvent = new Ajv2020({ validateFormats: false }).compile(JSON.parse(readFileSync('schemas/learning-event.schema.json', 'utf-8')) as object);

/** 全項目の入力欄は折りたたんである。開いてから使う */
const openAll = (page: Page) => page.getByText('すべての設定とアラーム設定').click();

/** 長い時間を進める。計算と数値の表示はそのままで、時間のかかる波形の描画だけを隠す */
async function advance(page: Page, ms: number): Promise<void> {
  const hide = await page.addStyleTag({ content: '.waves { display: none !important; }' });
  await page.clock.runFor(ms);
  await hide.evaluate((e) => { (e as Element).remove(); });
}

test('ポータルが起動し、レジストリの機器とシナリオを表示する', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'CE-sim 統合医療機器シミュレータ' })).toBeVisible();
  await expect(page.getByText('教育用モデルです')).toBeVisible();
  await page.getByText('このシステムの機器とシナリオの一覧').click();
  await expect(page.getByRole('cell', { name: 'ventilator', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'monitor', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'ards-peep-titration' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0); // レジストリ検証エラーなし
  expect(consoleErrors).toEqual([]);
});

test('人工呼吸器: 波形と測定値が動き、設定変更・不正値の拒否・回路開放のアラームが画面に出る', async ({ page }) => {
  await page.goto('/');
  await openAll(page);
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
  await openAll(page);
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

test('人工呼吸器: 回路開放で無呼吸アラームと SpO2 低下、再接続で回復する', async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install(); // 脱飽和と回復に 1 分以上かかるので、画面の時計を進める
  await page.goto('/');
  await openAll(page);
  const alarms = page.locator('#vent-alarms');
  const spo2 = async () => parseFloat(await page.locator('#patient-values dt:text-is("SpO2（患者）") + dd').innerText());
  await page.getByLabel('FiO2 [%]').fill('21'); // 酸素の貯えが少ない条件で確かめる
  await page.getByRole('button', { name: '設定を適用' }).click();
  await advance(page, 120_000); // FiO2 変更後の値に落ち着かせる
  expect(await spo2()).toBeGreaterThanOrEqual(96);

  await page.getByRole('button', { name: '回路を開放' }).click();
  await advance(page, 15_000);
  await expect(alarms.locator('li.alarm-high').filter({ hasText: /^無呼吸$/ })).toBeVisible();
  await advance(page, 45_000);
  expect(await spo2()).toBeLessThan(90); // MR-009: 室内気で約 1 分
  await page.getByRole('button', { name: '回路を接続' }).click();
  await advance(page, 60_000);
  await expect(alarms).toHaveText('アラームなし');
  expect(await spo2()).toBeGreaterThanOrEqual(95);
});

test('人工呼吸器: モードを切り替えると入力項目と換気が変わり、PSV のバックアップは解除ボタンで止まる', async ({ page }) => {
  await page.goto('/');
  await openAll(page);
  const mode = page.getByLabel('換気モード'), apply = page.getByRole('button', { name: '設定を適用' });
  const pinsp = page.getByLabel(/^吸気圧 Pinsp/), vt = page.getByLabel(/^一回換気量 VT/), ps = page.getByLabel(/^プレッシャーサポート/);
  await expect(vt).toBeVisible();
  await expect(pinsp).toBeHidden();

  await mode.selectOption('PCV');
  await expect(vt).toBeHidden();
  await expect(ps).toBeHidden();
  await pinsp.fill('25');
  await apply.click();
  await expect(page.locator('#vent-numerics dt:text-is("最高気道内圧 PIP") + dd')).toHaveText('25 cmH2O', { timeout: 15_000 });

  await mode.selectOption('PSV');
  await expect(ps).toBeVisible();
  await page.getByLabel(/^無呼吸時間/).fill('5');
  await apply.click();
  const alarms = page.locator('#vent-alarms'), release = page.getByRole('button', { name: 'バックアップ解除' });
  await expect(release).toBeDisabled();
  await page.getByLabel(/自発呼吸の吸気努力/).fill('0'); // PSV を選ぶと自発呼吸が入るので、止めて無呼吸にする
  await page.getByLabel(/自発呼吸の吸気努力/).blur();
  await expect(alarms).toContainText('無呼吸・バックアップ換気中', { timeout: 15_000 });
  await release.click();
  await expect(alarms).not.toContainText('バックアップ換気中');
});

test('人工呼吸器: 空欄は未入力として拒否し、大きな換気量でも波形の頭が切れない', async ({ page }) => {
  await page.goto('/');
  await openAll(page);
  const vt = page.getByLabel(/^一回換気量 VT/), apply = page.getByRole('button', { name: '設定を適用' });
  await vt.fill('');
  await apply.click();
  await expect(page.getByRole('alert')).toHaveText('一回換気量 VT [mL]: 未入力（100〜3000 で入力）');

  await vt.fill('1200');
  await page.getByLabel(/^気道内圧上限/).fill('70');
  await apply.click();
  await expect(page.locator('#vent-numerics dt:text-is("呼気一回換気量 VTe") + dd')).toHaveText(/^1(19|20)\d mL$/, { timeout: 20_000 });
  // 換気量の段（下 1/3）の上端に線が張り付いていないこと
  const clipped = await page.locator('#vent-waves').evaluate((c) => {
    const cv = c as HTMLCanvasElement, d = cv.getContext('2d')?.getImageData(0, (cv.height * 2) / 3, cv.width, 2).data ?? [];
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if ((d[i + 3] ?? 0) > 0) n++;
    return n;
  });
  expect(clipped).toBe(0);
});

test('モニタ: 人工呼吸器と同じ患者を表示し、回路開放でアラームが出て、再接続で消える', async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install();
  await page.goto('/');
  const alarms = page.locator('#mon-alarms');
  const value = (label: string) => page.locator(`#mon-numerics dt:text-is("${label}") + dd`);
  const wave = () => page.locator('#mon-waves').evaluate((c) => (c as HTMLCanvasElement).toDataURL());
  await advance(page, 20_000);
  await page.clock.runFor(200); // 隠していた波形を描き直させる
  const before = await wave();
  await page.clock.runFor(1_000);
  expect(await wave()).not.toBe(before);
  await expect(alarms).toHaveText('アラームなし');
  await expect(value('呼吸数')).toHaveText('15 /min');
  const spo2 = await page.locator('#patient-values dt:text-is("SpO2（患者）") + dd').innerText();
  await expect(value('SpO2')).toHaveText(spo2);

  await page.getByRole('button', { name: '回路を開放' }).click();
  await advance(page, 22_000);
  await expect(alarms.locator('li.alarm-high')).toHaveText(['無呼吸', 'CO2 検出なし']);
  await expect(value('呼吸数')).toHaveText('0 /min');
  await page.getByRole('button', { name: '回路を接続' }).click();
  await advance(page, 30_000);
  await expect(alarms).toHaveText('アラームなし');
  await expect(value('呼吸数')).toHaveText('15 /min');

  // 患者を替えると、設定を保ったままモニタも同じ患者になる
  await page.locator('#vent-preset').selectOption('adult-ards-moderate');
  await page.clock.runFor(1_000);
  await expect(value('SpO2')).toHaveText('90 %'); // 患者は 89.7%（PEEP 5・FiO2 50%）
});

test('モニタ: 上下限の変更でアラームが変わり、不正な値は拒否する', async ({ page }) => {
  await page.goto('/');
  await page.getByText('アラームの上下限').click();
  const alarms = page.locator('#mon-alarms'), apply = page.getByRole('button', { name: 'アラーム設定を適用' });
  const high = page.getByLabel('心拍数 [/min] 上限');
  await high.fill('60');
  await apply.click();
  await expect(alarms).toHaveText('頻脈');
  await high.fill('40'); // 下限 50 より低い
  await apply.click();
  await expect(page.getByRole('alert')).toHaveText('心拍数 [/min]: 下限 50 は上限 40 より小さくする');
  await expect(alarms).toHaveText('頻脈'); // 前の設定のまま
  await high.fill('');
  await apply.click();
  await expect(page.getByRole('alert')).toContainText('上下限が数値でない');
  await high.fill('60');
  const hrLimit = page.locator('#mon-numerics .mon-limit').first();
  await expect(hrLimit).toHaveText('50–60'); // 適用済みの値だけを表示する
  await page.getByLabel('心拍数 [/min] アラームを使う').uncheck();
  await apply.click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(alarms).toHaveText('アラームなし');
  await expect(hrLimit).toHaveText('上下限アラーム停止中');
});

test('シナリオ: 承認済みなら教員モードにしなくても選べる。開始すると増悪して SpO2 が下がり、終了すると最初の状態に戻る', async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install();
  await page.goto('/');
  await openAll(page);
  const start = page.getByRole('button', { name: 'シナリオを開始' }), stop = page.getByRole('button', { name: 'シナリオを終了' });
  const status = page.locator('#scenario-status'), elapsed = page.locator('#scenario-elapsed');
  const spo2 = async () => parseFloat(await page.locator('#mon-numerics dt:text-is("SpO2") + dd').innerText());
  // 未承認のシナリオが学生に出ないことは、単体テスト（scenario.test.ts）で確かめる
  await expect(page.getByLabel(/教員モード/)).not.toBeChecked();
  await expect(page.locator('#scenario-select option')).toHaveText(['ARDS 患者の低酸素血症：PEEP・FiO2 調整（MVP サンプル）']);
  await expect(status).toHaveText('シナリオは実行していません。');
  await page.locator('#vent-preset').selectOption('adult-copd'); // 前の患者や設定は引き継がない
  await start.click();
  await expect(status).toContainText('実行中: ARDS');
  await expect(page.locator('#vent-preset option:checked')).toHaveText('シナリオの患者');
  await expect(page.getByLabel(/^一回換気量 VT/)).toHaveValue('450'); // シナリオの初期設定
  await advance(page, 10_000);
  await expect(elapsed).toHaveText(/^経過 0:(09|10)$/);
  expect(await spo2()).toBeGreaterThanOrEqual(99);
  await advance(page, 85_000); // 30〜90 秒で増悪する。その後の経過と PEEP の効果は単体テストで確かめる
  expect(await spo2()).toBeLessThanOrEqual(97);

  await stop.click();
  await expect(status).toHaveText('シナリオは実行していません。');
  await expect(stop).toBeDisabled();
  await expect(page.locator('#vent-preset')).toHaveValue('adult-normal'); // 始める前の患者（COPD）には戻らない
  await expect(page.getByLabel(/^一回換気量 VT/)).toHaveValue('500'); // 機器も既定の設定に戻る
  await page.clock.runFor(1_000);
  expect(await spo2()).toBeGreaterThanOrEqual(98);
});

test('学習ログ: 演習を完走すると自己評価の後に結果が出て、記録が端末に残り、書き出しと削除ができる', async ({ page }) => {
  test.setTimeout(90_000);
  const external: string[] = [];
  page.on('request', (r) => { if (!/^(http:\/\/localhost:4173|blob:|data:)/.test(r.url())) external.push(r.url()); });
  page.on('dialog', (d) => { void d.accept(); });
  await page.clock.install();
  await page.goto('/');
  await openAll(page);
  await page.getByLabel(/教員モード/).check();
  await page.getByRole('button', { name: 'シナリオを開始' }).click();
  await expect(page.locator('#scenario-status')).toContainText('実行中');
  await page.getByText('アラームの上下限').click();
  await page.getByLabel('SpO2 [%] 下限').fill('99.5'); // 増悪の始めにアラームを出して、確認の採点まで通す
  await page.getByRole('button', { name: 'アラーム設定を適用' }).click();
  await page.getByLabel('PEEP [cmH2O]', { exact: true }).fill('10');
  await page.getByRole('button', { name: '設定を適用', exact: true }).click();
  await advance(page, 60_000);
  await expect(page.locator('#mon-alarms li')).toHaveText('SpO2 下限');
  await expect(page.locator('#mon-alarms li')).not.toHaveClass(/acked/);
  await page.getByRole('button', { name: 'モニタのアラームを確認' }).click();
  await page.clock.runFor(100);
  await expect(page.locator('#mon-alarms li')).toHaveClass(/acked/);
  await page.getByRole('button', { name: 'シナリオを終了' }).click();

  // 結果は、すべての問いに答えるまで見せない
  const submit = page.getByRole('button', { name: '提出して結果を見る' });
  await expect(page.locator('#results')).toHaveCount(0);
  await submit.click();
  await expect(page.locator('#debrief').getByRole('alert')).toHaveText('未入力の項目があります。');
  for (const t of await page.locator('#debrief textarea').all()) await t.fill('肺胞の虚脱');
  await submit.click();
  await expect(page.locator('#debrief h3').first()).toHaveText('結果: 8 / 8 点');
  await expect(page.locator('#results li').first()).toContainText('達成（2/2 点）');
  await page.locator('#debrief textarea').fill('アラームを確認する');
  await page.getByRole('button', { name: '提出する' }).click();
  await expect(page.locator('#debrief')).toContainText('振り返りを記録しました');

  // 2 回目は患者の変更で中断する
  await page.getByRole('button', { name: 'シナリオを開始' }).click();
  await expect(page.locator('#scenario-status')).toContainText('実行中');
  await expect(page.locator('#vent-preset option:checked')).toHaveText('シナリオの患者'); // 悪化しても「正常肺」と出さない
  await page.locator('#vent-preset').selectOption('adult-copd');
  await expect(page.locator('#scenario-status')).toHaveText('シナリオは実行していません。');
  await expect(page.locator('#vent-preset option')).not.toContainText(['シナリオの患者']);

  await page.reload();
  await page.getByText('学習の記録').click();
  const records = page.locator('#records li'), id = await page.locator('#anon-id').innerText();
  expect(id).toMatch(/^S-[A-Z0-9]{4}-[A-Z0-9]{2}$/);
  await expect(records).toHaveText(['1 回目: ards-peep-titration（8 / 8 点）', '2 回目: ards-peep-titration（中断）']);

  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'JSON で書き出す' }).click()]);
  const chunks: Buffer[] = [];
  for await (const c of await file.createReadStream()) chunks.push(c as Buffer);
  const log = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { eventType: string; actor: object; payload: Record<string, unknown> }[];
  for (const e of log) expect(checkLearningEvent(e), JSON.stringify(checkLearningEvent.errors)).toBe(true);
  for (const e of log) expect(Object.keys(e).sort()).toEqual(['actor', 'context', 'eventId', 'eventType', 'payload', 'seq', 'sessionId', 'tsRelMs']); // 日付・時刻などの項目が無い
  expect(log.map((e) => JSON.stringify(e.actor)).every((a) => a === JSON.stringify({ anonId: id, role: 'CE' }))).toBe(true);
  const types = log.map((e) => e.eventType);
  for (const t of ['session.start', 'device.alarm.raise', 'device.alarm.ack', 'patient.vital.sample', 'scenario.check.hit', 'self_assessment.submit', 'reflection.submit', 'debrief.view', 'session.end']) expect(types, t).toContain(t);
  expect(log.filter((e) => e.eventType === 'device.setting.change').map((e) => e.payload)).toEqual([
    { device: 'monitor', key: 'limits.spo2.low', from: 90, to: 99.5 }, { device: 'ventilator', key: 'peepCmH2O', from: 5, to: 10 },
  ]);

  // 採点に使う値が実際に入っている（キーの綴り違いだと、avoid 項目が必ず「避けられた」になる）
  const pplat = log.filter((e) => e.eventType === 'patient.vital.sample').map((e) => (e.payload.values as Record<string, unknown>)['ventilator.pplatCmH2O']);
  expect(pplat.length).toBeGreaterThanOrEqual(59);
  for (const v of pplat) { expect(v).toBeGreaterThan(5); expect(v).toBeLessThan(30); }

  const other = await page.context().newPage(); // 別のタブで ID を替えると、このタブも前の記録を見せない
  other.on('dialog', (d) => { void d.accept(); });
  await other.goto('/');
  await other.getByText('学習の記録').click();
  await other.getByRole('button', { name: '新しい ID で始める' }).click();
  await expect(page.locator('#anon-id')).not.toHaveText(id);
  await expect(records).toHaveText(['記録はありません']);
  await other.close();
  await page.getByRole('button', { name: '新しい ID で始める' }).click();
  await expect(page.locator('#anon-id')).not.toHaveText(id);
  await expect(records).toHaveText(['記録はありません']);
  await page.getByRole('button', { name: '記録をすべて消す' }).click();
  await expect.poll(() => page.evaluate(() => new Promise<number>((ok) => {
    const r = indexedDB.open('ce-sim', 1);
    r.onsuccess = () => { const c = r.result.transaction('events').objectStore('events').count(); c.onsuccess = () => { ok(c.result); }; };
  }))).toBe(0); // 前の ID の記録も消える
  expect(external).toEqual([]);
});

test('AI の問いかけ: 既定では使わず、見せた全文だけを Ollama に渡し、失敗しても定型の問いかけが残る', async ({ page }) => {
  const calls: { url: string; body: string | null }[] = [];
  let ok = true;
  const release: (() => void)[] = [];
  let hold = false;
  await page.route('http://localhost:11434/**', async (route) => {
    calls.push({ url: route.request().url(), body: route.request().postData() });
    const headers = { 'Access-Control-Allow-Origin': '*' };
    if (route.request().url().endsWith('/api/tags')) { await route.fulfill({ headers, json: { models: [{ name: 'local' }, { name: 'x:cloud', remote_host: 'https://ollama.com' }] } }); return; }
    if (hold) await new Promise<void>((r) => { release.push(r); });
    await route.fulfill(ok ? { headers, json: { message: { content: JSON.stringify({ questions: ['<b>何</b>に気づきましたか？', 'PEEP を 99 にしますか？'] }) } } } : { headers, status: 500, body: '{}' }).catch(() => undefined);
  });
  page.on('dialog', (d) => { void d.accept(); });
  await page.goto('/');
  await page.getByLabel(/教員モード/).check();
  const run = async () => {
    await page.getByRole('button', { name: 'シナリオを開始' }).click();
    await expect(page.locator('#scenario-status')).toContainText('実行中');
    await page.getByRole('button', { name: 'シナリオを終了' }).click();
    for (const t of await page.locator('#debrief textarea').all()) await t.fill('肺胞の虚脱');
    await page.getByRole('button', { name: '提出して結果を見る' }).click();
    await expect(page.locator('#rule-questions li')).toHaveCount(3);
  };
  await run();
  expect(calls).toEqual([]); // 選ぶまで、確認の通信もしない

  await page.getByLabel(/AI にも問いかけ/).check();
  await expect(page.locator('#feedback select option')).toHaveText(['local']);
  expect(calls.filter((c) => c.body)).toEqual([]); // 選んだだけでは記録を渡さない
  const preview = await page.locator('#ai-preview').textContent(), id = await page.locator('#anon-id').textContent() ?? '';
  expect(preview).toContain('肺胞の虚脱');
  expect(preview).not.toContain(id);
  const send = page.getByRole('button', { name: 'この内容を AI に渡す' }), status = page.locator('#ai-status');
  await send.click();
  await expect(page.locator('#ai-answer')).toContainText('AI 生成（local）');
  await expect(page.locator('#ai-answer li')).toHaveText(['<b>何</b>に気づきましたか？']); // HTML として解釈しない。記録に無い数値の文は出さない
  const sent = JSON.parse(calls.find((c) => c.body)?.body ?? '') as { messages: { content: string }[] };
  expect(sent.messages.map((m) => m.content)).toEqual([preview]);

  const save = async () => {
    const [f] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'JSON で書き出す' }).click()]);
    const parts: Buffer[] = [];
    for await (const c of await f.createReadStream()) parts.push(c as Buffer);
    return JSON.parse(Buffer.concat(parts).toString('utf-8')) as { eventType: string; payload: unknown }[];
  };
  await page.getByText('学習の記録', { exact: true }).click();
  expect((await save()).filter((e) => e.eventType.startsWith('ai.'))).toMatchObject([
    { eventType: 'ai.feedback.request', payload: { provider: 'ollama', model: 'local', prompt: preview } },
    { eventType: 'ai.feedback.shown', payload: { provider: 'ollama', model: 'local', label: 'AI 生成', questions: ['<b>何</b>に気づきましたか？'] } },
  ]);

  // 待っている間に「やめる」と、返事を使わない
  hold = true;
  await send.click();
  await expect.poll(() => release.length).toBe(1);
  await page.getByRole('button', { name: 'やめる' }).click();
  await expect(status).toContainText('中止しました');
  await expect(page.locator('#ai-answer li')).toHaveCount(0);
  await expect(send).toBeFocused();
  release.pop()?.();
  hold = false;

  ok = false;
  await send.click();
  await expect(status).toContainText('AI の問いかけは表示できません');
  await expect(page.locator('#rule-questions li')).toHaveCount(3);

  // 返事を待つ間に記録を消したら、後から届いた返事を記録しない
  ok = true; hold = true;
  await send.click();
  await expect.poll(() => release.length).toBe(1);
  const other = await page.context().newPage(); // 別のタブで消しても、待っていた返事で記録が復活しない
  other.on('dialog', (d) => { void d.accept(); });
  await other.goto('/');
  await other.getByText('学習の記録', { exact: true }).click();
  await other.getByRole('button', { name: '記録をすべて消す' }).click();
  await expect(page.locator('#feedback')).toHaveCount(0);
  await expect(page.locator('#records li')).toHaveText(['記録はありません']);
  await other.close();
  release[0]?.();
  hold = false;
  await run();
  const types = (await save()).map((e) => e.eventType);
  expect(types).toContain('debrief.view');
  expect(types.filter((t) => t.startsWith('ai.'))).toEqual([]);

  // 教員モードを外すと、学生には定型の問いかけだけを出す（教員判断 2026-12-23）
  await page.getByRole('button', { name: 'シナリオを開始' }).click();
  await expect(page.locator('#scenario-status')).toContainText('実行中');
  await page.getByLabel(/教員モード/).uncheck();
  await page.getByRole('button', { name: 'シナリオを終了' }).click();
  for (const t of await page.locator('#debrief textarea').all()) await t.fill('x');
  await page.getByRole('button', { name: '提出して結果を見る' }).click();
  await expect(page.locator('#rule-questions li')).toHaveCount(3);
  await expect(page.locator('#use-ai')).toHaveCount(0);
});

test('操作感: 設定を選び、ダイヤルで変え、確定して初めて換気に反映される。行った操作とアラームの原因が示される', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  const tile = (name: string) => page.locator('.vent-tile', { hasText: name }), knob = page.getByRole('slider');
  const confirm = page.getByRole('button', { name: '確定', exact: true }), actions = page.locator('#action-list'), now = page.locator('#now-list');
  const pip = page.locator('#vent-numerics dt:text-is("最高気道内圧 PIP") + dd');
  await advance(page, 10_000);
  const before = await pip.innerText();
  await expect(confirm).toBeDisabled();

  await tile('PEEP').click();
  await expect(tile('PEEP')).toHaveAttribute('aria-pressed', 'true');
  await expect(knob).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.getByRole('button', { name: '1 目盛り上げる' }).click();
  await expect(knob).toHaveAttribute('aria-valuenow', '7');
  await advance(page, 10_000);
  await expect(pip).toHaveText(before); // 確定するまでは反映しない
  await expect(actions).toHaveText('まだありません。');
  await page.getByRole('button', { name: '取り消す' }).click();
  await expect(tile('PEEP').locator('strong')).toHaveText('5');

  // ドラッグで右へ 90° 回すと 6 目盛り。押す（動かさないクリック）と確定する
  await tile('PEEP').click();
  const box = await knob.boundingBox();
  if (!box) throw new Error('ダイヤルが無い');
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y - 30);
  await page.mouse.down();
  for (let d = 5; d <= 92; d += 3) await page.mouse.move(x + 30 * Math.sin((d * Math.PI) / 180), y - 30 * Math.cos((d * Math.PI) / 180));
  await page.mouse.up();
  await expect(tile('PEEP')).toContainText('5→11');
  await expect(tile('PEEP')).toContainText('未確定');
  expect(await knob.boundingBox()).toEqual(box); // 回している間にダイヤルの位置がずれない
  await expect(actions).toHaveText('まだありません。'); // 回し終わりを「押した」と扱わない
  // 1 目盛りに満たない回転、右クリックでは確定も変更もしない
  await page.mouse.move(x, y - 30); await page.mouse.down(); await page.mouse.move(x + 6, y - 29.4); await page.mouse.up();
  await knob.click({ button: 'right' });
  await expect(actions).toHaveText('まだありません。');
  await expect(tile('PEEP')).toContainText('5→11');
  await knob.click();
  await advance(page, 10_000);
  await expect(actions).toContainText('PEEP 5 → 11 cmH2O');
  expect(parseFloat(await pip.innerText())).toBeCloseTo(parseFloat(before) + 6, 0);

  // モードを替えると、そのモードの設定に入れ替わる。まだ確定していないので換気は変わらない
  await page.getByRole('button', { name: 'PCV', exact: true }).click();
  await expect(tile('一回換気量')).toBeHidden();
  await expect(tile('吸気圧')).toBeVisible();
  await expect(page.getByRole('button', { name: 'VCV', exact: true })).toHaveAttribute('aria-pressed', 'true'); // 使用中のモードはまだ VCV
  await expect(page.getByRole('button', { name: 'PCV（未確定）' })).toBeVisible();
  await page.getByRole('button', { name: '取り消す' }).click();
  await expect(tile('一回換気量')).toBeVisible();

  // 下限 0.5 から上げると、刻みの倍数（1、2…）に揃う
  await tile('換気回数').click();
  await page.keyboard.press('PageDown'); await page.keyboard.press('PageDown');
  await expect(knob).toHaveAttribute('aria-valuenow', '0.5');
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
  await expect(knob).toHaveAttribute('aria-valuenow', '2');
  await page.keyboard.press('Escape');
  await expect(tile('換気回数').locator('strong')).toHaveText('15');

  // 範囲外は、折りたたんだ欄の外に理由を出す（呼吸時間に収まらない吸気時間）
  await tile('吸気時間').click();
  for (let i = 0; i < 7; i++) await page.keyboard.press('PageUp');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: '取り消す' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.getByRole('button', { name: '回路を開放' }).click();
  await advance(page, 15_000);
  await expect(now).toContainText('回路開放');
  await expect(now).toContainText('人工呼吸器: 換気が止まっています');
  await expect(page.locator('.scene-state')).toHaveText('回路が外れています。換気されていません。');
  await expect(page.locator('#scene-airway')).toHaveAttribute('data-alarm', 'high');
  await advance(page, 10_000);
  await expect(page.locator('#mon-numerics .in-alarm-high dt')).toHaveText(['呼吸数', 'EtCO2']);
  await page.getByRole('button', { name: 'モニタのアラームを確認' }).click();
  await page.clock.runFor(100);
  await expect(page.locator('#mon-numerics .in-alarm-high')).toHaveClass([/acked/, /acked/]);
  await expect(now).toContainText('無呼吸（確認済み）');
});

test('画面の幅: どの幅でも横にはみ出さず、患者の絵が機器を大きく押し下げない', async ({ page }) => {
  await page.goto('/');
  for (const width of [390, 720, 1009, 1088, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    const [over, scene] = await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.querySelector('.scene')?.getBoundingClientRect().height ?? Infinity]);
    expect(over, `${width}px`).toBeLessThanOrEqual(0);
    expect(scene, `${width}px`).toBeLessThan(320);
  }
});

test('麻酔器: 選ぶと画面が切り替わり、用手換気・酸素フラッシュ・吸入酸素濃度が動く', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await page.getByLabel('気道の機器（同時に 1 台）').selectOption('anesthesia');
  await expect(page.getByRole('heading', { name: '麻酔器' })).toBeVisible();
  const nums = page.locator('#anes-numerics'), value = (label: string) => nums.locator(`dt:text-is("${label}") + dd`);
  const confirm = page.getByRole('button', { name: '確定', exact: true });
  await advance(page, 20_000);
  await expect(value('呼気一回換気量 VTe')).toHaveText(/^(49|50)\d mL$/);
  // 新鮮ガス 2 L/min・50% では、再呼吸のぶん設定より低い濃度を吸う（定常は 43%）
  await expect(value('吸入酸素濃度 FiO2')).toHaveText(/^4\d %$/);
  await expect(page.locator('#anes-alarms')).toHaveText('アラームなし');
  // 患者の絵と「いま起きていること」も麻酔器になる
  await expect(page.locator('.scene-state')).toHaveText('麻酔器につながっています。');

  // 用手換気: バッグを強く押すと一回換気量が増える
  await page.getByRole('button', { name: 'MAN（用手）' }).click();
  await confirm.click();
  await advance(page, 20_000);
  await expect(value('用手の吸気圧')).toHaveText('12 cmH2O');
  const vteMid = Number(/\d+/.exec(await value('呼気一回換気量 VTe').innerText())?.[0]);
  await page.getByLabel('バッグを押す強さ 強').click();
  await confirm.click();
  await advance(page, 20_000);
  await expect(value('用手の吸気圧')).toHaveText('20 cmH2O');
  expect(Number(/\d+/.exec(await value('呼気一回換気量 VTe').innerText())?.[0])).toBeGreaterThan(vteMid);

  // 低流量の空気にすると吸入酸素濃度が下がり、酸素フラッシュを押すと戻る
  await page.getByText('すべての設定とアラーム設定').click();
  await page.getByLabel('新鮮ガス酸素濃度 [%]').fill('21');
  await page.getByLabel('新鮮ガス流量 [L/min]').fill('0.5');
  await page.getByLabel('吸入酸素濃度下限 [%]').fill('21');
  await page.getByRole('button', { name: '設定を適用' }).click();
  await advance(page, 300_000);
  await expect(value('吸入酸素濃度 FiO2')).toHaveText(/^(1\d|20) %$/);
  await expect(page.locator('#anes-alarms')).toContainText('吸入酸素濃度下限');

  await page.locator('#anes-flush').hover();
  await page.mouse.down();
  await advance(page, 30_000);
  await page.mouse.up();
  await expect(value('吸入酸素濃度 FiO2')).toHaveText(/^(8\d|9\d|100) %$/);
  await expect(page.locator('#action-list')).toContainText('急速酸素供給（O2 フラッシュ）を押しました');

  // 気化器: セボフルランを開けると麻酔薬濃度と MAC が上がり、2 つ同時には開けられない
  await page.getByLabel('新鮮ガス流量 [L/min]').fill('6');
  await page.getByLabel('セボフルラン気化器 [Vol%]').fill('2');
  await page.getByRole('button', { name: '設定を適用' }).click();
  await advance(page, 300_000);
  await expect(value('MAC')).toHaveText(/^(0\.[3-9]|1\.\d)\d?$/);
  await expect(value('呼気終末濃度 Et(セボフルラン)')).toHaveText(/^[01]\.\d+ Vol%$/);
  await page.getByLabel('デスフルラン気化器 [Vol%]').fill('6');
  await page.getByRole('button', { name: '設定を適用' }).click();
  await expect(page.locator('#anes-errors')).toContainText('インターロック');

  // 人工呼吸器に戻すと麻酔器の画面は消え、時間の進みは 1 つ分のまま（前の Session が走り続けない）
  await page.getByLabel('気道の機器（同時に 1 台）').selectOption('ventilator');
  await expect(page.locator('#anes-numerics')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '人工呼吸器' })).toBeVisible();
  const frames = await page.evaluate(() => new Promise<number>((done) => {
    let n = 0;
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => { n++; return raf(cb); };
    setTimeout(() => { window.requestAnimationFrame = raf; done(n); }, 300);
  }));
  expect(frames).toBeLessThan(40); // 1 つの Session なら 1 フレームにつき 1 回
});

test('麻酔器: CO2 吸収剤を使い切ると再呼吸のアラームが出て、回路を外すと PEEP 低下が出る', async ({ page }) => {
  // 模擬時間で 12 分ぶん進めるので、既定の 30 秒では足りない（遅い CI では 1 分前後かかる）
  test.setTimeout(120_000);
  await page.clock.install();
  await page.goto('/');
  await page.getByLabel('気道の機器（同時に 1 台）').selectOption('anesthesia');
  const nums = page.locator('#anes-numerics'), value = (label: string) => nums.locator(`dt:text-is("${label}") + dd`);
  const alarms = page.locator('#anes-alarms');
  // 低流量にすると再呼吸が増え、吸収剤が枯れたときの影響が大きくなる
  await page.getByText('すべての設定とアラーム設定').click();
  await page.getByLabel('新鮮ガス流量 [L/min]').fill('1');
  await page.getByRole('button', { name: '設定を適用' }).click();
  await advance(page, 60_000);
  await expect(value('吸気 CO2 FiCO2')).toHaveText('0.0 mmHg');
  await expect(value('CO2 吸収剤の残り（教育用）')).toHaveText(/^(99|100) %$/);

  await page.getByText('トラブルを起こす（教員用）').click();
  await page.getByRole('button', { name: 'CO2 吸収剤を使い切らせる' }).click();
  await advance(page, 300_000);
  await expect(alarms).toContainText('吸気 CO2 上昇');
  await expect(value('吸気 CO2 FiCO2')).not.toHaveText('0.0 mmHg');
  await expect(value('CO2 吸収剤の残り（教育用）')).toHaveText('0 %');

  await page.getByRole('button', { name: 'CO2 吸収剤を新品に替える' }).click();
  await advance(page, 300_000);
  await expect(alarms).not.toContainText('吸気 CO2 上昇');

  await page.getByRole('button', { name: '回路を外す' }).click();
  await advance(page, 40_000);
  await expect(alarms).toContainText('PEEP/CPAP 低下');
  await page.getByRole('button', { name: '回路をつなぐ' }).click();
  await advance(page, 60_000);
  await expect(alarms).not.toContainText('PEEP/CPAP 低下');
});

test('麻酔器: 余剰ガス排除が詰まると回路に圧が溜まり、リークで換気量が落ちる', async ({ page }) => {
  // 模擬時間で 4 分ぶん進める
  test.setTimeout(120_000);
  await page.clock.install();
  await page.goto('/');
  await page.getByLabel('気道の機器（同時に 1 台）').selectOption('anesthesia');
  const nums = page.locator('#anes-numerics'), value = (label: string) => nums.locator(`dt:text-is("${label}") + dd`);
  const alarms = page.locator('#anes-alarms');
  await advance(page, 60_000);
  await expect(value('回路に溜まった圧（教育用）')).toHaveText('0.0 cmH2O');
  const vte = await value('呼気一回換気量 VTe').textContent();

  await page.getByText('トラブルを起こす（教員用）').click();
  await page.getByRole('button', { name: '余剰ガス排除を詰まらせる' }).click();
  await advance(page, 60_000);
  await expect(alarms).toContainText('気道内圧持続的上昇');
  await expect(value('回路に溜まった圧（教育用）')).not.toHaveText('0.0 cmH2O');
  await page.getByRole('button', { name: '余剰ガス排除の詰まりを直す' }).click();
  await advance(page, 60_000);
  await expect(alarms).not.toContainText('気道内圧持続的上昇');
  await expect(value('回路に溜まった圧（教育用）')).toHaveText('0.0 cmH2O');

  await page.getByRole('button', { name: '回路にリークを作る' }).click();
  await advance(page, 60_000);
  await expect(value('呼気一回換気量 VTe')).not.toHaveText(vte ?? '');
  await expect(alarms).toContainText('分時換気量下限');
});

test('麻酔器: シナリオの実行中は気道の機器を変えられない', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'シナリオを開始' }).click();
  await expect(page.getByLabel('気道の機器（同時に 1 台）')).toBeDisabled();
  await expect(page.locator('#airway-note')).toHaveText('シナリオの実行中は気道の機器を変えられません。');
  await page.getByRole('button', { name: 'シナリオを終了' }).click();
  await expect(page.getByLabel('気道の機器（同時に 1 台）')).toBeEnabled();
});

test('麻酔器のシナリオ: timeline が吸収剤を枯らし、新鮮ガス流量を上げて完走すると満点になる（段階 6d-3）', async ({ page }) => {
  // 模擬時間で 10 分ぶん進める
  test.setTimeout(120_000);
  await page.clock.install();
  await page.goto('/');
  await page.getByLabel('気道の機器（同時に 1 台）').selectOption('anesthesia');
  await page.getByLabel(/教員モード/).check(); // 未承認（draft）のシナリオ
  await page.locator('#scenario-select').selectOption('anesthesia-absorber-exhausted');
  await page.getByRole('button', { name: 'シナリオを開始' }).click();
  await expect(page.locator('#scenario-status')).toContainText('実行中: 低流量麻酔中の CO2 再呼吸');

  const alarms = page.locator('#anes-alarms'), monAlarms = page.locator('#mon-alarms');
  await page.getByText('すべての設定とアラーム設定').click();
  await expect(page.getByLabel('新鮮ガス流量 [L/min]')).toHaveValue('1'); // シナリオの初期設定
  await advance(page, 55_000);
  await expect(alarms).toHaveText('アラームなし');

  // 60 秒で timeline が吸収剤を枯らす（学習ログに残る）。
  // 確認の期限（60 秒）に間に合わせるため、出たらすぐ確認する
  const ackWhenRaised = async (list: typeof alarms, text: string, button: string) => {
    for (let i = 0; i < 12 && !(await list.textContent())?.includes(text); i++) await advance(page, 30_000);
    await expect(list).toContainText(text);
    await page.getByRole('button', { name: button }).click();
  };
  await ackWhenRaised(alarms, '吸気 CO2 上昇', '麻酔器のアラームを確認');
  await ackWhenRaised(monAlarms, 'EtCO2 上限', 'モニタのアラームを確認');

  // 新鮮ガス流量を分時換気量（6 L/min）の 2 倍の 12 L/min 以上に上げる（正答の閾値。教員判断 2027-01-01、MR-038）
  await page.getByLabel('新鮮ガス流量 [L/min]').fill('12');
  await page.getByRole('button', { name: '設定を適用', exact: true }).click();
  await advance(page, 240_000);
  await expect(alarms).not.toContainText('吸気 CO2 上昇');

  await page.getByRole('button', { name: 'シナリオを終了' }).click();
  for (const t of await page.locator('#debrief textarea').all()) await t.fill('CO2 の再呼吸');
  await page.getByRole('button', { name: '提出して結果を見る' }).click();
  await expect(page.locator('#debrief h3').first()).toHaveText('結果: 8 / 8 点');
});

test('麻酔器: 始業点検でリークと O2 センサーの故障が見つかる（段階 6e）', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('気道の機器（同時に 1 台）').selectOption('anesthesia');
  await page.locator('#anes-checkout > summary').click();
  const result = page.locator('#anes-checkout-result');
  await page.locator('#anes-checkout-run').click();
  await expect(result).toContainText('自動判定はすべて合格しました');
  await expect(result).toContainText('自分で確かめる項目の残り 6 件');
  await expect(result).toContainText('圧低下 0.0 cmH2O');

  // 自分で確かめる項目にチェックを入れると残りが減る
  await page.locator('#anes-checkout-2').check();
  await page.locator('#anes-checkout-run').click();
  await expect(result).toContainText('自分で確かめる項目の残り 5 件');

  // アラームを出さない O2 センサーの故障も、始業点検なら見つかる
  await page.getByText('トラブルを起こす（教員用）').click();
  await page.getByRole('button', { name: '回路にリークを作る' }).click();
  await page.getByRole('button', { name: 'O2 センサーを故障させる' }).click();
  await page.locator('#anes-checkout-run').click();
  await expect(result).toContainText('不合格 2 件');
  await expect(result.locator('li.error')).toHaveCount(2);
  await expect(result).toContainText('リークテスト');
  await expect(result).toContainText('酸素濃度計の較正');
});

test('麻酔器: 酸素の配管が途絶えてもボンベを開ければ吸入酸素濃度が戻る（段階 6e-2）', async ({ page }) => {
  // 模擬時間で 10 分ぶん進める
  test.setTimeout(120_000);
  await page.clock.install();
  await page.goto('/');
  await page.getByLabel('気道の機器（同時に 1 台）').selectOption('anesthesia');
  const nums = page.locator('#anes-numerics'), value = (label: string) => nums.locator(`dt:text-is("${label}") + dd`);
  const alarms = page.locator('#anes-alarms');
  await advance(page, 120_000);
  await expect(value('酸素ボンベの残圧')).toHaveText('14.7 MPa');

  await page.getByText('トラブルを起こす（教員用）').click();
  await page.getByRole('button', { name: '酸素の供給を止める' }).click();
  await advance(page, 240_000);
  await expect(alarms).toContainText('O2 配管供給低下');
  await expect(value('吸入酸素濃度 FiO2')).toHaveText(/^[12][0-9] %$/); // 空気に切り替わっている（酸素消費のぶん 21% より下がる）

  await page.getByRole('button', { name: '酸素ボンベを開ける' }).click();
  await advance(page, 240_000);
  await expect(value('吸入酸素濃度 FiO2')).toHaveText(/^4[0-9] %$/);
  expect(Number((await value('酸素ボンベの残圧').innerText()).replace(' MPa', ''))).toBeLessThan(14.7);
  // 配管の原因は直っていないのでアラームは鳴り続ける
  await expect(alarms).toContainText('O2 配管供給低下');
});

test('麻酔器: 麻酔患者プリセットを選ぶと酸素化が下がり、PEEP を上げると戻る（段階 6g）', async ({ page }) => {
  test.setTimeout(120_000);
  await page.clock.install();
  await page.goto('/');
  await page.getByLabel('気道の機器（同時に 1 台）').selectOption('anesthesia');
  const value = (label: string) => page.locator(`#patient-values dt:text-is("${label}") + dd`);
  const spo2 = async () => Number(/\d+/.exec(await value('SpO2（患者）').innerText())?.[0]);
  // 酸素を足していない状態で比べる（酸素を流すと、どちらの患者も 100% に張り付いて差が見えない）
  await page.getByText('すべての設定とアラーム設定').click();
  const air = async () => {
    await page.getByLabel('新鮮ガス酸素濃度 [%]').fill('21');
    await page.getByLabel('新鮮ガス流量 [L/min]').fill('6');
    await page.getByLabel('吸入酸素濃度下限 [%]').fill('21');
    await page.getByRole('button', { name: '設定を適用' }).click();
    await advance(page, 180_000);
  };
  await air();
  const normal = await spo2();

  await page.locator('#anes-preset').selectOption('adult-anesthesia');
  await air();
  const anesthetized = await spo2();
  expect(anesthetized).toBeLessThan(normal);

  // 無気肺は PEEP で戻せる虚脱として扱っているので、PEEP を上げると酸素化が改善する
  await page.getByLabel('PEEP [cmH2O]').fill('12');
  await page.getByRole('button', { name: '設定を適用' }).click();
  await advance(page, 180_000);
  expect(await spo2()).toBeGreaterThan(anesthetized);
});
