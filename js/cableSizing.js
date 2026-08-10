// ==== cableSizing.js: 电缆载流量 / 压降 / 断路器选型核心模块 (修正版) ====
// 依据：GB 50054-2011、IEC 60364-5-52 表 B.52.2~B.52.5、IEC 60898-1
// 同时支持：ES Module (export) + 经典 <script> 加载 (window.CableSizing)

(function (root) {
  'use strict';

/** 标准截面积 (mm²) GB/T 3956-2008 */
const STANDARD_SIZES = [1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150, 185, 240, 300, 400, 500];

/** 国标断路器额定电流档 (A) GB 10963.1 / IEC 60898-1 */
const BREAKER_RATINGS = [6, 10, 13, 16, 20, 25, 32, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000];

/** 导体电阻率 ρ (Ω·mm²/m @ 20℃ 工程近似值) */
const RHO = { copper: 0.0175, aluminum: 0.0282 };

/** 基准载流量表：环境温度 30℃ / 空气中 / 单回路
 *  IEC 60364-5-52 表 B.52.2 (铜)、B.52.4 (铝)、PVC/XLPE/橡胶绝缘
 */
const AMPACITY_BASE = {
  pvc: {
    copper:   { 1.5: 17,  2.5: 23,  4: 31,  6: 40, 10: 54, 16: 73, 25: 95, 35: 117, 50: 141, 70: 179, 95: 216, 120: 250, 150: 287, 185: 330, 240: 384, 300: 442, 400: 532, 500: 615 },
    aluminum: { 2.5: 18,  4: 24,   6: 31, 10: 42, 16: 56, 25: 73, 35: 90,  50: 108, 70: 138, 95: 165, 120: 191, 150: 219, 185: 252, 240: 294, 300: 339, 400: 408, 500: 471 }
  },
  xlpe: {
    copper:   { 1.5: 23,  2.5: 31,  4: 42,  6: 54, 10: 75, 16: 100, 25: 133, 35: 164, 50: 198, 70: 253, 95: 306, 120: 354, 150: 407, 185: 469, 240: 546, 300: 628, 400: 754, 500: 870 },
    aluminum: { 2.5: 24,  4: 32,   6: 42, 10: 57, 16: 76, 25: 99, 35: 122, 50: 147, 70: 189, 95: 226, 120: 263, 150: 302, 185: 348, 240: 405, 300: 467, 400: 561, 500: 648 }
  },
  rubber: {
    copper:   { 1.5: 19,  2.5: 26,  4: 35,  6: 45, 10: 61, 16: 81, 25: 106, 35: 131, 50: 158, 70: 200, 95: 241, 120: 278, 150: 318, 185: 362, 240: 424, 300: 486, 400: 579, 500: 660 },
    aluminum: { 2.5: 21,  4: 27,   6: 35, 10: 47, 16: 63, 25: 81, 35: 100, 50: 119, 70: 152, 95: 182, 120: 210, 150: 240, 185: 273, 240: 318, 300: 364, 400: 432, 500: 489 }
  }
};

/** 敷设方式修正系数 k_install（IEC 60364-5-52 表 B.52.1）
 *  ⚠ 修复：buried 原值 1.10（错误放大）→ 0.83（正确折减）
 */
const INSTALL_FACTOR = {
  air:    1.00,   // 空气中敷设 / 桥架
  tray:   0.95,   // 多回路桥架/托盘
  conduit:0.80,   // 穿管（PVC/金属管）敷设
  buried: 0.83    // 直埋（土壤热阻 2.5 K·m/W）
};

/** 环境温度修正系数 k_temp（基准 30℃）
 *  注：不同绝缘材料工作温度极限不同（PVC 70℃、XLPE 90℃、橡胶 65℃）
 */
const TEMP_FACTOR = {
  pvc:    { 20: 1.12, 25: 1.06, 30: 1.00, 35: 0.94, 40: 0.87, 45: 0.79, 50: 0.71, 55: 0.61, 60: 0.50 },
  xlpe:   { 20: 1.10, 25: 1.05, 30: 1.00, 35: 0.96, 40: 0.91, 45: 0.87, 50: 0.82, 55: 0.76, 60: 0.71, 65: 0.65, 70: 0.58, 75: 0.50, 80: 0.41 },
  rubber: { 20: 1.08, 25: 1.04, 30: 1.00, 35: 0.96, 40: 0.91, 45: 0.87, 50: 0.82, 55: 0.76, 60: 0.71 }
};

/** 综合修正系数
 *  k = k_install × k_temp × k_grouping
 *  k_grouping 默认 1.0（单回路），UI 如需多回路可扩展为 0.80/0.70 等
 */
function deratingFactor({ insulation = 'pvc', install = 'air', ambient = 30, grouping = 1.0 } = {}) {
  const kInstall = INSTALL_FACTOR[install] ?? 1.0;
  const kTemp    = TEMP_FACTOR[insulation]?.[ambient] ?? 1.0;
  return Number((kInstall * kTemp * grouping).toFixed(3));
}

/** 电压降 ΔU 与百分比（线电压基准）
 *  单相：ΔU = 2·I·L·ρ/S
 *  三相：ΔU = √3·I·L·ρ/S
 */
function voltageDrop({ phase, length, current, area, material, voltage }) {
  const rho = RHO[material === 'aluminum' ? 'aluminum' : 'copper'];
  const factor = phase === 'three' ? Math.sqrt(3) : 2;
  const U0 = voltage ?? (phase === 'three' ? 380 : 220); // 中国标准相/线电压
  const dV = (factor * rho * length * current) / area;
  return {
    dV: Number(dV.toFixed(3)),
    pct: Number(((dV / U0) * 100).toFixed(2)),
    U0
  };
}

/** 断路器匹配：In ≥ I_design，向上取国标档 */
function matchBreaker(iDesign) {
  for (const b of BREAKER_RATINGS) {
    if (b >= iDesign) return b;
  }
  return BREAKER_RATINGS[BREAKER_RATINGS.length - 1];
}

/** 核心推荐函数
 *  校验两项：① 修正后载流量 I_z ≥ I_design  ② 压降 ≤ dropLimitPct
 *  返回对象含全部中间量，便于 UI 渲染
 */
function recommendCable({
  current,               // A，计算电流（无裕量）
  material,              // 'copper' | 'aluminum'
  insulation,            // 'pvc' | 'xlpe' | 'rubber'
  install,               // 'air' | 'tray' | 'conduit' | 'buried'
  ambient = 30,          // ℃，环境温度
  phase = 'single',      // 'single' | 'three'
  length = 0,            // m，单程长度
  voltage,               // V，如未给则用 220/380 基准
  dropLimitPct = 5,      // %，压降上限（默认 5%）
  minArea = 0            // mm²，最小允许截面（如三相 ≥15 kW → 4）
} = {}) {
  // ----- 1. 计算电流 → 设计电流（25% 长期裕量） -----
  const I_calc   = current;
  const I_design = I_calc * 1.25;

  // ----- 2. 基准表 & 综合修正系数 -----
  const tbl    = AMPACITY_BASE[insulation]?.[material] ?? AMPACITY_BASE.pvc.copper;
  const factor = deratingFactor({ insulation, install, ambient });
  const U0     = voltage ?? (phase === 'three' ? 380 : 220);

  // ----- 3. 线性遍历：找首个同时满足「载流量 + 压降」的最小截面 -----
  let chosen = null;
  for (const area of STANDARD_SIZES) {
    if (area < minArea) continue;
    const baseA = tbl[area] ?? 0;
    const I_z   = Math.round(baseA * factor);
    const { dV, pct } = voltageDrop({ phase, length, current: I_calc, area, material, voltage: U0 });
    const ampOk  = I_z >= I_design;
    const dropOk = pct <= dropLimitPct;
    if (ampOk && dropOk) {
      chosen = { area, baseA, I_z, dV, dVPct: pct, ampOk, dropOk, pass: true };
      break;
    }
  }

  // ----- 4. 全部不合格 → 最大档 + 并联建议（兜底） -----
  if (!chosen) {
    const area = STANDARD_SIZES[STANDARD_SIZES.length - 1];
    const baseA = tbl[area];
    const I_z   = Math.round(baseA * factor);
    const { dV, pct } = voltageDrop({ phase, length, current: I_calc, area, material, voltage: U0 });
    const ampOk  = I_z >= I_design;
    const dropOk = pct <= dropLimitPct;
    const parallelN = Math.max(1, Math.ceil(I_design / Math.max(1, I_z)));
    const parallelI = parallelN * I_z;
    const parallelDV = (phase === 'three' ? Math.sqrt(3) : 2) *
                       RHO[material] * length * I_calc / (area * parallelN);
    const parallelPct = (parallelDV / U0) * 100;
    chosen = {
      area, baseA, I_z, dV, dVPct: pct, ampOk, dropOk, pass: false, reachedMax: true,
      parallel: {
        n: parallelN,
        totalI_z: parallelI,
        dV: parallelDV,
        dVPct: parallelPct,
        pass: parallelI >= I_design && parallelPct <= dropLimitPct
      }
    };
  }

  // ----- 5. 断路器匹配（≥ I_design） -----
  const breaker = matchBreaker(I_design);

  // ----- 6. 埋地场景强制提示 -----
  const buriedHint = (install === 'buried')
    ? '【埋地敷设】建议选用铠装电缆（如 YJV22 / VV22）或穿管（PVC/PE 管)防护，避免机械损伤与潮气侵入。'
    : '';

  return {
    I_calc:  Number(I_calc.toFixed(2)),
    I_design:Number(I_design.toFixed(2)),
    breaker,
    factor:  Number(factor.toFixed(3)),
    chosen,
    buriedHint,
    // 回显用原始参数（确保 UI 一致性）
    material, insulation, install, ambient, phase, length
  };
}

/** UI 辅助：中文名称映射（确保输入/输出一致性） */
const INSULATION_NAME = { pvc: 'PVC', xlpe: 'XLPE（交联聚乙烯）', rubber: '橡胶 Rubber' };
const MATERIAL_NAME   = { copper: '铜 Copper', aluminum: '铝 Aluminum' };
const INSTALL_NAME    = { air: '空气中敷设', tray: '桥架敷设', conduit: '穿管敷设', buried: '直埋敷设' };
const PHASE_NAME      = { single: '单相 220V', three: '三相 380V' };

/** 渲染结果摘要（纯 HTML，可直接插入 DOM） */
function renderSummary(result) {
  const {
    I_calc, I_design, breaker, chosen, buriedHint,
    material, insulation, install, ambient, phase
  } = result;
  const insName   = INSULATION_NAME[insulation] ?? insulation;
  const matName   = MATERIAL_NAME[material] ?? material;
  const instName  = INSTALL_NAME[install] ?? install;
  const phaseName = PHASE_NAME[phase] ?? phase;

  const verdict = chosen.pass
    ? `<span style="color:#059669">✓ 合格（载流量 ≥ 设计电流 且 压降 ≤ ${5}%）</span>`
    : (() => {
        const reasons = [];
        if (!chosen.ampOk)  reasons.push('载流量不达标（I_z < I_design）');
        if (!chosen.dropOk) reasons.push('压降超限（> ${dropLimitPct}%）');
        return `<span style="color:#dc2626">✗ 不合格：${reasons.join(' + ')}</span>`;
      })();

  return `
    <div class="summary space-y-2 text-sm">
      <div>系统：${phaseName} ｜ 材质：${matName} ｜ 绝缘：${insName} ｜ 敷设：${instName} ｜ 环境温度：${ambient}℃</div>
      <div>计算电流 I_calc：<b>${I_calc} A</b>（PF=0.85）</div>
      <div>设计电流 I_design：<b>${I_design} A</b>（I_calc × 1.25 长期裕量）</div>
      <div>综合修正系数：${result.factor}（=k_install × k_temp）</div>
      <div>推荐断路器 In：<b>${breaker} A</b>（≥ I_design，向上取国标档）</div>
      <div>推荐截面积：<b>${chosen.area} mm²</b></div>
      <div>修正后载流量 I_z：${chosen.I_z} A ${chosen.ampOk ? '✓' : '✗'}</div>
      <div>压降 ΔU：${chosen.dV.toFixed(2)} V (${chosen.dVPct.toFixed(2)}%) ${chosen.dropOk ? '✓' : '✗'}</div>
      <div>${verdict}</div>
      ${buriedHint
        ? `<div class="mt-2 text-xs text-amber-600 border-l-4 pl-2 border-amber-400 bg-amber-50">⚠ ${buriedHint}</div>`
        : ''}
      ${chosen.reachedMax
        ? `<div class="mt-2 text-xs text-red-600 border-l-4 pl-2 border-red-400 bg-red-50">
           已到最大档（${chosen.area} mm²）仍不合格：
           建议并联 ${chosen.parallel?.n || 2} 根，或提升供电电压等级 / 缩短距离。
         </div>`
        : ''}
    </div>
  `.trim();
}

// ============================================================================
// §13. 兼容层：双模式导出 (ES Module + 经典 <script> window 全局)
// ============================================================================
const CableSizingAPI = {
  STANDARD_SIZES, BREAKER_RATINGS, AMPACITY_BASE, INSTALL_FACTOR, TEMP_FACTOR,
  RHO, deratingFactor, voltageDrop, matchBreaker, recommendCable, renderSummary,
  INSULATION_NAME, MATERIAL_NAME, INSTALL_NAME, PHASE_NAME
};

// 挂载到 window 供非模块脚本访问
root.CableSizing = CableSizingAPI;

})(typeof window !== 'undefined' ? window : globalThis);