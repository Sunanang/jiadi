/**
 * 家底 · 账本领域：normalizeData + 实物估值建议（本地、不联网）
 */

/**
 * 家底 · 实物资产（本地估值建议）
 * 不联网；建议价不自动入账，需用户采用。
 */

export const PHYS_MODES = ['depreciate', 'flat', 'appreciate'];

/** 档位 → 年化比例 */
export const PHYS_TIERS = {
  depreciate: { slow: 0.10, mid: 0.20, fast: 0.35 },
  appreciate: { slow: 0.02, mid: 0.05, fast: 0.10 },
};

export const BUILTIN_PHYS_CATALOG = [
  { id: 'home', name: '住宅', defaultMode: 'flat', defaultRate: 0, builtin: true },
  { id: 'car', name: '车辆', defaultMode: 'depreciate', defaultRate: 0.20, builtin: true },
  { id: 'phone', name: '手机', defaultMode: 'depreciate', defaultRate: 0.35, builtin: true },
  { id: 'computer', name: '电脑', defaultMode: 'depreciate', defaultRate: 0.20, builtin: true },
  { id: 'camera', name: '影像器材', defaultMode: 'depreciate', defaultRate: 0.20, builtin: true },
  { id: 'watch', name: '手表珠宝', defaultMode: 'flat', defaultRate: 0, builtin: true },
  { id: 'appliance', name: '家电家具', defaultMode: 'depreciate', defaultRate: 0.10, builtin: true },
  { id: 'hobby', name: '乐器运动', defaultMode: 'depreciate', defaultRate: 0.20, builtin: true },
  { id: 'other', name: '其它实物', defaultMode: 'depreciate', defaultRate: 0.20, builtin: true },
];

/** 全局边界：折旧不低于购入价 5%；增值不超过购入价 200% / 无成本时不超过上次估值 150% */
export const PHYS_BOUNDS = {
  minCostRatio: 0.05,
  maxCostRatio: 2,
  maxAmountRatio: 1.5,
};

export function defaultPhysCatalog() {
  return BUILTIN_PHYS_CATALOG.map(c => ({ ...c }));
}

export function physTierFromRate(mode, rate) {
  if (mode === 'flat') return null;
  const table = PHYS_TIERS[mode];
  if (!table) return 'mid';
  const r = Number(rate) || 0;
  let best = 'mid', dist = Infinity;
  for (const [k, v] of Object.entries(table)) {
    const d = Math.abs(v - r);
    if (d < dist) { dist = d; best = k; }
  }
  return best;
}

export function physRateFromTier(mode, tier) {
  if (mode === 'flat') return 0;
  const table = PHYS_TIERS[mode] || PHYS_TIERS.depreciate;
  return table[tier] ?? table.mid;
}

/** 两个 YYYY-MM-DD 之间的整月数（不足一月计 0） */
export function wholeMonthsBetween(fromYmd, toYmd) {
  const a = String(fromYmd || '').split('-').map(Number);
  const b = String(toYmd || '').split('-').map(Number);
  if (a.length < 3 || b.length < 3 || a.some(n => !Number.isFinite(n)) || b.some(n => !Number.isFinite(n))) return 0;
  let months = (b[0] - a[0]) * 12 + (b[1] - a[1]);
  if (b[2] < a[2]) months -= 1;
  return Math.max(0, months);
}

function roundMoney(n) {
  return Math.round(Number(n) * 100) / 100;
}

function applyCurve(base, mode, rate, months) {
  if (!Number.isFinite(base) || base < 0) return 0;
  if (mode === 'flat' || !rate || months <= 0) return roundMoney(base);
  const years = months / 12;
  /* 折旧年化 >100% 时按 100% 封顶，避免 factor 为负把刚买的东西直接打成 0 */
  const r = mode === 'depreciate' ? Math.min(1, rate) : rate;
  const factor = mode === 'appreciate' ? (1 + r) : (1 - r);
  if (factor < 0) return 0;
  return roundMoney(base * Math.pow(factor, years));
}

/**
 * 边界：全局默认 + 自定义品类可选覆盖。
 * rule: { type:'ratio'|'abs', value:number }
 */
export function applyPhysBounds(suggested, mode, cost, amount, cat) {
  if (mode === 'flat' && !(cat && (cat.minRule || cat.maxRule))) return roundMoney(suggested);
  let v = suggested;
  const minR = cat && cat.minRule, maxR = cat && cat.maxRule;
  let floor = null;
  if (minR) {
    if (minR.type === 'abs') floor = minR.value;
    else if (cost != null) floor = cost * minR.value;
  } else if (mode === 'depreciate') {
    floor = cost != null ? cost * PHYS_BOUNDS.minCostRatio : 0;
  }
  if (floor != null) v = Math.max(v, floor);
  let cap = null;
  if (maxR) {
    if (maxR.type === 'abs') cap = maxR.value;
    else if (cost != null) cap = cost * maxR.value;
    /* 比例上限依赖购入价；无成本时跳过，避免误按当前估值裁切 */
  } else if (mode === 'appreciate') {
    cap = cost != null ? cost * PHYS_BOUNDS.maxCostRatio : (amount || 0) * PHYS_BOUNDS.maxAmountRatio;
  }
  if (cap != null) v = Math.min(v, cap);
  return roundMoney(Math.max(0, v));
}

/**
 * @returns {null | { amount, months, source:'cost'|'last', mode, rate, clamped, label }}
 */
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function suggestPhysical(account, today = null, catalog = null) {
  if (!account || !account.physical) return null;
  const todayStr = today || localToday();
  const mode = PHYS_MODES.includes(account.physMode) ? account.physMode : 'flat';
  const rate = mode === 'flat' ? 0 : Math.min(2, Math.max(0, Number(account.physRate) || 0));
  /* cost≤0 视为无购入价（赠品/填错），回退按上次估值，避免建议恒为 0 被默认采用清零 */
  const costRaw = account.cost != null && Number.isFinite(Number(account.cost)) ? Number(account.cost) : null;
  const cost = costRaw != null && costRaw > 0 ? costRaw : null;
  const costDate = account.costDate || account.opened || null;
  const cat = Array.isArray(catalog) ? catalog.find(c => c.id === account.physCat) : null;

  let base, anchor, source;
  /* 持平：不折旧也不增值 —— 基准必须是「上次估值」，绝不能拿购入价当建议值，
     否则八年前买的自住房会被建议回 2015 年的成交价（界面还写着"估算"），一按采用就把净资产打回原形。 */
  if (mode === 'flat') {
    base = Number(account.amount) || 0;
    anchor = account.physAnchor || account.date || todayStr;
    source = 'last';
  } else if (cost != null && costDate) {
    base = cost; anchor = costDate; source = 'cost';
  } else {
    base = Number(account.amount) || 0;
    /* 无购入价时用 physAnchor 做折旧起点；盘点只刷新 date 不清锚点，避免每月「未改价」把折旧重置 */
    anchor = account.physAnchor || account.date || todayStr;
    source = 'last';
  }
  const months = wholeMonthsBetween(anchor, todayStr);
  let raw = applyCurve(base, mode, rate, months);
  const beforeClamp = raw;
  raw = applyPhysBounds(raw, mode, cost, account.amount, cat);
  const modeLabel = mode === 'depreciate' ? '折旧' : mode === 'appreciate' ? '增值' : '持平';
  const srcLabel = source === 'cost' ? '按成本/购入价' : '按上次估值';
  const tier = physTierFromRate(mode, rate);
  const tierLabel = mode === 'flat' ? '' : ({ slow: '慢档', mid: '中档', fast: '快档' }[tier] || '');
  return {
    amount: raw,
    months,
    source,
    mode,
    rate,
    clamped: beforeClamp !== raw,
    /* 持平没有时间维度，别显示「0 个月」误导成还没开始折旧 */
    label: mode === 'flat' ? `${srcLabel} · ${modeLabel}` : `${srcLabel} · ${months} 个月 · ${modeLabel}${tierLabel ? '·' + tierLabel : ''}`,
  };
}

/**
 * 陈旧：评估日顺延 N 个自然月（月末截断）后，今天严格大于该日。
 * 与首页/明细历史口径一致：满整月纪念日当天不算陈旧。
 */
export function physicalIsStale(account, today, staleMonthCount = 2) {
  if (!account || account.closed) return false;
  const t = today || localToday();
  const from = String(account.date || t);
  const parts = from.split('-').map(Number);
  if (parts.length < 3 || parts.some(n => !Number.isFinite(n))) return false;
  let y = parts[0], m = parts[1], d = parts[2];
  m += Math.max(0, Number(staleMonthCount) || 0);
  while (m > 12) { y += 1; m -= 12; }
  while (m < 1) { y -= 1; m += 12; }
  const end = new Date(y, m, 0).getDate();
  d = Math.min(d, end);
  const due = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return t > due;
}

/**
 * 待确认清单项。
 * 仅收录：建议价与当前估值有差，或估值已陈旧（可点采用确认刷新日期）。
 * 默认勾选：折旧/增值 且（陈旧或偏离>20%）且金额有差；持平 / 无差默认不勾选。
 */
export function listPhysicalPending(accounts, opts = {}) {
  const today = opts.today || localToday();   // 本地日历日：toISOString 是 UTC，东八区凌晨会差一天
  const staleMonths = opts.staleMonths ?? 2;
  const divergePct = opts.divergePct ?? 0.2;
  const catalog = opts.catalog || null;
  const out = [];
  for (const a of accounts || []) {
    if (!a || !a.physical || a.closed) continue;
    const sug = suggestPhysical(a, today, catalog);
    if (!sug) continue;
    const cur = Number(a.amount) || 0;
    const diff = roundMoney(sug.amount - cur);
    const changed = Math.abs(diff) >= 0.01;
    const denom = Math.max(Math.abs(cur), 1);
    const diverge = Math.abs(diff) / denom > divergePct;
    const stale = physicalIsStale(a, today, staleMonths);
    if (!changed && !stale) continue; /* 无差且未陈旧：清单里没必要出现 */
    const mode = a.physMode || 'flat';
    const defaultChecked = mode !== 'flat' && (stale || diverge) && changed;
    out.push({
      id: a.id,
      name: a.name,
      amount: cur,
      suggested: sug.amount,
      diff,
      stale,
      diverge,
      mode,
      remind: a.remind !== false,
      label: sug.label,
      clamped: sug.clamped,
      defaultChecked,
    });
  }
  return out;
}

export function normalizePhysRule(rule, label, fail) {
  if (rule === undefined || rule === null || rule === '') return undefined;
  if (!rule || typeof rule !== 'object') fail(label + ' 格式无效');
  const type = rule.type;
  if (type !== 'ratio' && type !== 'abs') fail(label + ' 类型须为 ratio 或 abs');
  const value = Number(rule.value);
  if (!Number.isFinite(value) || value < 0 || value > 1e12) fail(label + ' 数值无效');
  if (type === 'ratio' && value > 10) fail(label + ' 比例过大');
  return { type, value: Math.round(value * 10000) / 10000 };
}

export function normalizePhysCatalog(raw, fail) {
  const builtins = new Map(BUILTIN_PHYS_CATALOG.map(c => [c.id, { ...c }]));
  const customs = [];
  const seenCustom = new Set();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') fail('实物品类格式无效');
      let id = typeof item.id === 'string' ? item.id.trim() : '';
      if (builtins.has(id)) {
        const b = builtins.get(id);
        const minRule = normalizePhysRule(item.minRule, '品类下限', fail);
        const maxRule = normalizePhysRule(item.maxRule, '品类上限', fail);
        /* 内置：名称/默认方向以内置为准；允许覆盖上下限 */
        if (minRule) b.minRule = minRule; else delete b.minRule;
        if (maxRule) b.maxRule = maxRule; else delete b.maxRule;
        continue;
      }
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      if (!name || name.length > 40) fail('实物品类名称无效');
      if (!id) id = 'custom-' + Date.now().toString(36);
      if (!/^custom-[\w.-]{1,64}$/.test(id)) fail('自定义品类 id 须以 custom- 开头');
      if (seenCustom.has(id)) fail('实物品类重复：' + id);
      seenCustom.add(id);
      const defaultMode = PHYS_MODES.includes(item.defaultMode) ? item.defaultMode : 'depreciate';
      let defaultRate = Number(item.defaultRate);
      if (!Number.isFinite(defaultRate) || defaultRate < 0 || defaultRate > 2) defaultRate = physRateFromTier(defaultMode, 'mid');
      if (defaultMode === 'flat') defaultRate = 0;
      const row = { id, name, defaultMode, defaultRate, builtin: false };
      const minRule = normalizePhysRule(item.minRule, '品类下限', fail);
      const maxRule = normalizePhysRule(item.maxRule, '品类上限', fail);
      if (minRule) row.minRule = minRule;
      if (maxRule) row.maxRule = maxRule;
      customs.push(row);
    }
  }
  return [...builtins.values(), ...customs];
}

export function todayStr(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;}
export function normalizeData(o){
  const fail = msg=>{throw new Error(msg);};
  const text = (v,label,max=1000)=>{ if(typeof v!=='string' || v.length>max) fail(label+' 必须是文本且不超过 '+max+' 字'); return v; };
  const money = (v,label,max=1e12)=>{ if(typeof v!=='number' || !Number.isFinite(v) || v<0 || v>max || Math.round(v*100)/100!==v) fail(label+' 必须是范围内的有效非负金额（最多两位小数）'); return v; };
  const date = (v,label,empty=false)=>{
    if(empty && v==='') return v;
    const parsed=typeof v==='string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v+'T00:00:00Z') : null;
    if(!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10)!==v) fail(label+' 不是有效日期');
    return v;
  };
  if(!o || typeof o!=='object' || Array.isArray(o)) fail('不是合法的 JSON 对象');
  if(o.v!==undefined && o.v!==1) fail('不支持的数据版本');
  if(!Array.isArray(o.accounts)) fail('文件里没有 accounts 数组');
  for(const k of ['members','archived','snapshots','physCatalog']) if(o[k]!==undefined && !Array.isArray(o[k])) fail(k+' 必须是数组');
  const names=new Set(), ids=new Set(), cats=['现金','存款','投资','固定资产','负债'];
  const palette=['#2F4B6E','#5B8CB8','#6E9A72','#9CA3AF','#7A5C3E','#4E6B4F'];
  const physCatalog=normalizePhysCatalog(o.physCatalog, fail);
  const physIds=new Set(physCatalog.map(c=>c.id));
  const members=(o.members||[]).map((m,i)=>{
    if(typeof m==='string') m={name:m};
    if(!m || typeof m!=='object') fail('成员格式无效');
    const name=text(m.name,'成员名称',80).trim();
    if(!name || names.has(name)) fail('成员名称为空或重复'); names.add(name);
    const color=(v,fallback)=>{ if(v===undefined) return fallback; if(typeof v!=='string' || !/^#[0-9a-f]{6}$/i.test(v)) fail('成员颜色须为六位十六进制颜色'); return v; };
    return {name,color:color(m.color,palette[i%palette.length]),colorDark:color(m.colorDark,m.color||palette[i%palette.length]),shared:name==='共同'};
  });
  const accounts=o.accounts.map((a,i)=>{
    if(!a || typeof a!=='object' || Array.isArray(a)) fail('账户格式无效');
    const id=text(a.id===undefined?'import-'+i:a.id,'账户 ID',100);
    if(!id || ids.has(id)) fail('账户 ID 为空或重复'); ids.add(id);
    const name=text(a.name,'账户名称',120).trim(); if(!name) fail('账户名称为空');
    const cat=a.cat===undefined?(a.isDebt?'负债':'现金'):a.cat; if(!cats.includes(cat)) fail('未知账户类别');
    const member=text(a.member===undefined?'共同':a.member,'账户成员',80).trim(); if(!member) fail('账户成员为空');
    if(!names.has(member)){ if(o.members!==undefined && o.members.length) fail('账户归属不存在的成员：'+member); names.add(member); members.push({name:member,color:palette[members.length%palette.length],colorDark:palette[members.length%palette.length],shared:member==='共同'}); }
    for(const k of ['inNet','remind','closed','isDebt','closedInNet','physical']) if(a[k]!==undefined && typeof a[k]!=='boolean') fail(k+' 必须为布尔值');
    if(a.isDebt!==undefined && a.isDebt!==(cat==='负债')) fail('账户类别与是否负债不一致');
    const amount=money(a.amount,'账户余额'), dt=date(a.date===undefined?todayStr():a.date,'数据日期');
    if(a.history!==undefined && !Array.isArray(a.history)) fail('账户历史必须为数组');
    const history=(a.history||[]).map(h=>{ if(!h || typeof h!=='object') fail('历史记录格式无效'); return {date:date(h.date,'历史日期'),amount:money(h.amount,'历史余额')}; }).sort((a,b)=>a.date.localeCompare(b.date));
    if(history.some(h=>h.date>dt)) fail('历史记录日期晚于账户数据日期');
    if(a.months!==undefined && (!Number.isInteger(a.months) || a.months<0)) fail('记录期数无效');
    const base={id,name,cat,member,amount,prev:money(a.prev===undefined?amount:a.prev,'上次余额'),date:dt,opened:date(a.opened===undefined?dt:a.opened,'开户日'),due:date(a.due===undefined?'':a.due,'到期日',true),note:text(a.note===undefined?'':a.note,'备注'),inNet:a.inNet!==false,remind:a.remind!==false,isDebt:cat==='负债',closed:!!a.closed,closedAt:date(a.closedAt===undefined?'':a.closedAt,'关闭日',true),closedInNet:a.closedInNet!==false,months:a.months===undefined?new Set(history.map(h=>h.date.slice(0,7))).size:a.months,history};
    if(!a.physical) return base;
    if(cat==='负债') fail('负债账户不能标为实物');
    const physCat=text(a.physCat===undefined?'other':a.physCat,'实物品类',80).trim();
    if(!physIds.has(physCat)) fail('未知实物品类：'+physCat);
    const physMode=PHYS_MODES.includes(a.physMode)?a.physMode:'depreciate';
    let physRate = a.physRate === undefined || a.physRate === null || a.physRate === ''
      ? (physMode === 'flat' ? 0 : (BUILTIN_PHYS_CATALOG.find(c => c.id === physCat)?.defaultRate ?? 0.2))
      : Number(a.physRate);
    if(!Number.isFinite(physRate) || physRate<0 || physRate>2) fail('实物年化比例无效');
    if(physMode==='flat') physRate=0;
    const out={...base,physical:true,physCat,physMode,physRate};
    if(a.cost!==undefined && a.cost!==null && a.cost!==''){
      const c = money(a.cost,'成本/购入价');
      if(c > 0){
        out.cost = c;
        out.costDate=date(a.costDate===undefined?out.opened:a.costDate,'购入日');
      }
      /* cost≤0 直接丢弃，等同未填购入价 */
    }
    if(!(out.cost > 0)){
      const anchor = date(a.physAnchor === undefined ? out.date : a.physAnchor, '实物估值锚点');
      out.physAnchor = anchor;
    }
    return out;
  });
  const snapshots=(o.snapshots||[]).map(sn=>{
    if(!sn || typeof sn!=='object' || typeof sn.month!=='string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(sn.month)) fail('快照月份无效');
    const out={month:sn.month,A:money(sn.A,'快照资产',Number.MAX_SAFE_INTEGER/100),L:money(sn.L,'快照负债',Number.MAX_SAFE_INTEGER/100)};
    if(sn.date!==undefined){out.date=date(sn.date,'快照日期'); if(out.date.slice(0,7)!==out.month) fail('快照日期与月份不符');}
    if(sn.categories!==undefined){
      if(!sn.categories || typeof sn.categories!=='object') fail('快照分类无效');
      out.categories=Object.fromEntries(cats.slice(0,4).map(c=>[c,money(sn.categories[c],'分类资产',Number.MAX_SAFE_INTEGER/100)]));
      if(Object.values(out.categories).reduce((a,b)=>a+Math.round(b*100),0)!==Math.round(out.A*100)) fail('快照分类合计不等于总资产');
    }
    return out;
  });
  const archived=(o.archived||[]).map((a,i)=>{
    if(!a || typeof a!=='object') fail('归档成员格式无效');
    if(!Number.isInteger(a.accounts) || a.accounts<0 || typeof a.net!=='number') fail('归档成员金额或账户数无效');
    money(Math.abs(a.net),'归档成员净额',Number.MAX_SAFE_INTEGER/100);
    return {id:text(a.id===undefined?'archived-'+i:a.id,'归档 ID',100),name:text(a.name,'归档成员名称',80),accounts:a.accounts,net:a.net,note:text(a.note===undefined?'':a.note,'归档备注')};
  });
  let goal;
  if(o.goal!==undefined && o.goal!==null){
    const g=o.goal;
    if(!g || typeof g!=='object' || Array.isArray(g)) fail('净值目标格式无效');
    const amount=money(g.amount===undefined?0:g.amount,'目标金额');
    const year=Number.isInteger(g.year)?g.year:new Date().getFullYear();
    if(year<2000||year>2100) fail('净值目标年份超出范围');
    if(amount>0){ goal={year,amount}; const gname=text(g.name===undefined?'':g.name,'目标名称',60).trim(); if(gname) goal.name=gname; }
  }
  return {v:1,accounts,members,archived,snapshots,physCatalog,...(goal?{goal}:{})};
}
