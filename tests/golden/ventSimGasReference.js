/* eslint-disable */
// 参照実装（オラクル）: vent-sim index.html（main #17）の sat / shunt / targets / relax（ガス・循環部分）を
// 原文のまま写し、周辺のグローバル（P, S, gas, meas, wm, sim, PT）だけを引数で差し替えたもの。
// CE-sim の src/core/patient/physiology.ts がこれと一致することを tests/unit/physiology.test.ts で確認する。
// 改変箇所は「// CE-sim:」で示す。ここを「直す」ときは移植元の挙動変更として人間の確認が必要。

export function makeVentSimGas(init) {
  const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  const PT={
    // CE-sim: 正常肺の s0/smin を教科書に合わせて下げた（書籍検証 第13回）。移植元 vent-sim も同じ値にする必要がある
    normal:{name:"正常肺",Ri:8,Re:8,C:50,s0:.025,smin:.02},
    ards:{name:"ARDS",Ri:10,Re:10,C:25,s0:.35,smin:.10},
  };
  const P={type:init.type,hco3:24,rec:0,stiff:false,sec:false,derec:0,sh:0,dx:null,rm:0,speed:1};
  const S={mode:"VCV",PEEP:init.PEEP,FiO2:init.FiO2};
  const gas={PaCO2:40,PaO2:95,SpO2:97,HR:78,MAP:93,pH:7.4};
  const wm=null;
  const io={VA:init.VA,Pmean:init.Pmean,autoPEEP:init.autoPEEP,apnea:false};
  // CE-sim: 換気側（直近呼吸の窓・平均気道内圧）は入力で与える
  const minuteVA=()=>Math.max(.25,io.VA);
  const meas={get last(){return {Pmean:io.Pmean,autoPEEP:io.autoPEEP};}};
  const ventOff=()=>io.apnea;
  const sim={t:0,offEnd:undefined};
  const phOf=()=>6.1+Math.log10(P.hco3/(.03*gas.PaCO2));

  // ---- 以下 vent-sim 原文 ----
  const HB=14, sat=p=>{p=Math.max(p,.1);return 1/(23400/(p*p*p+150*p)+1);};
  function shunt(){
    const p=PT[P.type]; let s;
    const pk=S.mode==="APRV"?.85*(S.Phigh*S.Thigh+S.Plow*S.Tlow)/(S.Thigh+S.Tlow):S.PEEP;
    if(pk>=5) s=p.smin+(p.s0-p.smin)*Math.exp(-(pk-5)/5);
    else s=p.s0+(5-pk)*(p.knee||P.type==="ards"||p.s0-p.smin>.1?.03:.008);
    s=p.smin+(s-p.smin)*(1-.8*P.rec);
    if(P.stiff) s+=.12; if(P.sec) s+=.05;
    s+=P.derec;
    s+=P.sh+(P.dx==="deep"||P.dx==="ptx"?.25:P.dx==="plug"?.18:P.dx==="out"?.12:0);
    if(wm) s+=.1*wm.F;
    return clamp(s,.02,.65);
  }
  function targets(){
    const last=meas.last, VA=minuteVA();
    const PaCO2=clamp(.863*200/VA,15,150);
    const PAO2=Math.max(20,fio2()/100*713-gas.PaCO2/.8);
    const s=shunt();
    // CE-sim: 酸素結合能・溶解係数を教科書の 1.39／0.0031 に合わせた（書籍検証 第13回）
    const Cc=1.39*HB*sat(PAO2)+.0031*PAO2;
    const Ca=Cc-5*s/(1-s);
    let lo=5,hi=Math.max(PAO2,30);
    for(let k=0;k<40;k++){const mid=(lo+hi)/2;(1.39*HB*sat(mid)+.0031*mid<Ca)?lo=mid:hi=mid;}
    const PaO2=(lo+hi)/2;
    const Pmean=last?last.Pmean:8;
    const SpO2g=sat(gas.PaO2)*100;
    const stress=wm?wm.F:0;
    const ptx=P.dx==="ptx"?1:0, rm=P.rm>0?1:0;
    const MAP=93+18*stress-38*ptx-30*rm-Math.max(0,Pmean-10)*1.6-(last?last.autoPEEP:0)*3+Math.max(0,gas.PaCO2-45)*.25-Math.max(0,85-SpO2g)*.8;
    const HR=78+35*stress+30*ptx+15*rm+Math.max(0,92-SpO2g)*1.6+Math.max(0,gas.PaCO2-45)*.5+Math.max(0,90-MAP)*.7;
    return {PaCO2,PaO2,MAP,HR};
  }
  const fio2=()=>(P.dx==="equip"||P.o2fail)&&!P.bag?21:S.FiO2;
  function relaxGas(dt){ // CE-sim: relax() のうちケア・機器状態の更新を除いたガス・循環部分
    const T=targets(), d=dt*P.speed;
    const k=tau=>1-Math.exp(-d/tau);
    if(ventOff()||P.rm>0){gas.PaCO2=Math.min(150,gas.PaCO2+.1*d);sim.offEnd=sim.t;}
    else if(!(sim.t-(sim.offEnd??-1e9)<30&&T.PaCO2>gas.PaCO2)) gas.PaCO2+=(T.PaCO2-gas.PaCO2)*k(60);
    gas.PaO2+=(T.PaO2-gas.PaO2)*k(25);
    gas.MAP+=(T.MAP-gas.MAP)*k(10);
    gas.HR+=(T.HR-gas.HR)*k(10);
    gas.SpO2=sat(gas.PaO2)*100; gas.pH=phOf();
  }
  function settleGas(){
    for(let i=0;i<60;i++){const T=targets();Object.assign(gas,{PaCO2:T.PaCO2,PaO2:T.PaO2,MAP:T.MAP,HR:T.HR});}
    gas.SpO2=sat(gas.PaO2)*100; gas.pH=phOf();
  }
  // ---- 原文ここまで ----

  return {
    gas, S, io, sat, shunt, targets, settleGas,
    step(dt){ relaxGas(dt); sim.t+=dt; },
  };
}
