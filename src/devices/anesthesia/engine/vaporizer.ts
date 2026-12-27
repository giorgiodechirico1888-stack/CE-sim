import { PHYSIOLOGY } from '../../../core/patient/params';
import { ANES as K } from './params';

/**
 * 気化器と揮発性麻酔薬の取り込み（[設計案 04](../../../../docs/04-anesthesia-design.md) 段階 6c）。
 *
 * 回路のガス収支（circuit.ts）と同じ作りで、麻酔薬の濃度を 2 つの区画で追う。
 *   気化器 →（新鮮ガスに麻酔薬を混ぜる）→ 回路 ⇄ 患者（肺胞）
 * 吸う濃度は新鮮ガスと回路の戻りガスの混合、呼気終末濃度は肺胞の濃度とする。
 * 患者の区画は「機能的残気量 ＋ 血液への溶け込み」を 1 つの容積にまとめた教育用の近似で、
 * 血液／ガス分配係数が小さい薬（デスフルラン）ほど速く立ち上がる（MR-031）。
 *
 * 低流量では新鮮ガスの設定濃度と吸入濃度の差が大きくなるので、吸気・呼気の濃度測定が要る
 * （『TEXT 麻酔・蘇生学 改訂4版』PDF p.204）。これが段階 6c の学習目標。
 *
 * 扱わないもの: 薬ごとの心拍数作用（教員判断 2026-12-24 §6-4 で「入れない」）、導入時の過換気・
 * 心拍出量の影響、第 2 ガス効果と亜酸化窒素（§6-8 で扱わないと決定）、麻酔深度モニタ。
 */
export type Agent = 'sevoflurane' | 'desflurane';

export interface AgentSpec {
  label: string;
  /** 40 歳の最小肺胞内濃度 MAC [Vol%] */
  mac40Pct: number;
  /** 血液／ガス分配係数 */
  bloodGas: number;
  source: string;
}

/** 値はいずれも『TEXT 麻酔・蘇生学 改訂4版』PDF p.197 表9-5（MAC・分配係数）と各気化器の取扱説明書（ダイアル範囲） */
export const AGENTS: Record<Agent, AgentSpec> = {
  sevoflurane: {
    label: 'セボフルラン', mac40Pct: 1.71, bloodGas: 0.65,
    source: 'MAC 1.71 Vol%・血液／ガス 0.65 は『TEXT 麻酔・蘇生学 改訂4版』PDF p.197 表9-5。ダイアル 0〜8 Vol% は『気化器取扱説明書』PDF p.151',
  },
  desflurane: {
    label: 'デスフルラン', mac40Pct: 6, bloodGas: 0.45,
    source: 'MAC 6 Vol%・血液／ガス 0.45 は『TEXT 麻酔・蘇生学 改訂4版』PDF p.197 表9-5。ダイアル 2〜18 Vol% は『気化器(デスフルラン)取扱説明書』PDF p.16・p.100（0 は気化器オフ）',
  },
};

/**
 * 年齢を考えた MAC [Vol%]。『TEXT 麻酔・蘇生学 改訂4版』PDF p.200:
 * 「セボフルランでは年齢が 10 歳上がると MAC が 7.2% 減少する」。表 9-5 の値を 40 歳の値とみなし、
 * 同じ割合をどちらの薬にも当てる（教員判断 2026-12-24 §6-13 の年齢補正。MR-031）
 */
// shortcut: 年齢補正は成人だけに当てる。MAC は乳児で最も高く加齢とともに減る（『TEXT 麻酔・蘇生学 改訂4版』PDF p.200）ので、
// 単調な指数則は小児に当てはまらない。小児の肺モデルを入れるときに補正式ごと見直す（MR-031）
export const macAtAge = (agent: Agent, ageY: number) =>
  AGENTS[agent].mac40Pct * (1 - K.macPerDecadeFraction.value) ** ((ageY - K.macReferenceAgeY.value) / 10);

export interface AgentState {
  agent: Agent;
  /** 回路（混合槽）の麻酔薬濃度 Vol% */
  circuitPct: number;
  /** 吸う麻酔薬の濃度 Vol% */
  inspiredPct: number;
  /** 肺胞＝呼気終末の麻酔薬濃度 Vol% */
  alveolarPct: number;
}

export interface AgentInputs {
  /** 気化器のダイアル（新鮮ガスの麻酔薬濃度）Vol% */
  dialPct: number;
  freshGasFlowLpm: number;
  minuteVolumeLpm: number;
  vo2MlPerMin: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export const initAgent = (agent: Agent): AgentState => ({ agent, circuitPct: 0, inspiredPct: 0, alveolarPct: 0 });

/**
 * 患者側の区画の容積 L（機能的残気量 ＋ 血液に溶ける分。血液／ガス分配係数が大きい薬ほど大きい）。
 * shortcut: 機能的残気量は生理モデルの既定値のままで、患者ごとの frcMl（段階 6g）を見ていない。
 * 麻酔患者は FRC が下がるぶん麻酔薬の立ち上がりも速くなるはずだが、取り込みの式を変えるのは
 * CLAUDE.md の停止条件 1 に当たるので、教員の判断を待って寄せる（MR-026）
 */
export const distributionVolumeL = (agent: Agent) =>
  PHYSIOLOGY.apneaFrcMl.value / 1000 + AGENTS[agent].bloodGas * K.agentTissueVolumeL.value;

/** dtS 秒だけ進めた新しい麻酔薬の状態を返す（入力は変更しない） */
export function stepAgent(s: AgentState, inp: AgentInputs, dtS: number): AgentState {
  const fresh = Math.max(0, inp.dialPct);
  const fgfLps = Math.max(0, inp.freshGasFlowLpm) / 60;
  const mvLps = Math.max(K.minMinuteVolumeLpm.value, inp.minuteVolumeLpm) / 60;
  const vo2Lps = Math.max(0, inp.vo2MlPerMin) / 1000 / 60;

  const freshShare = clamp(fgfLps / mvLps, 0, 1);
  const inspiredPct = freshShare * fresh + (1 - freshShare) * s.circuitPct;

  // 患者（肺胞＋血液）は吸った濃度へ近づく。取り込みが続く間は呼気濃度が吸気濃度より低い
  const alveolarPct = s.alveolarPct + ((inspiredPct - s.alveolarPct) * mvLps * dtS) / distributionVolumeL(s.agent);

  // 回路の収支は酸素と同じ形（戻りは 分時換気量 − 酸素消費量、排出は 新鮮ガス流量 − 酸素消費量、入る室内気に麻酔薬は無い）
  const drawnLps = mvLps - Math.min(fgfLps, mvLps);
  const spareFreshLps = Math.max(0, fgfLps - mvLps);
  const spillLps = Math.max(0, fgfLps - vo2Lps);
  const entrainedLps = Math.max(0, vo2Lps - fgfLps);
  const returnedLps = Math.max(0, mvLps - vo2Lps);
  const d = (returnedLps * alveolarPct + spareFreshLps * fresh + entrainedLps * 0 - (drawnLps + spillLps) * s.circuitPct)
    / K.circuitVolumeL.value;

  return {
    agent: s.agent,
    circuitPct: Math.max(0, s.circuitPct + d * dtS),
    inspiredPct: Math.max(0, inspiredPct),
    alveolarPct: Math.max(0, alveolarPct),
  };
}

/** 呼気終末濃度から出した MAC の倍数（1.0 で 50% のヒトが皮膚切開に体動しない濃度） */
export const macOf = (s: AgentState, ageY: number) => s.alveolarPct / macAtAge(s.agent, ageY);
