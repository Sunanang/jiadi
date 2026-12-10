import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeData, suggestPhysical, listPhysicalPending, defaultPhysCatalog,
  physRateFromTier, wholeMonthsBetween, applyPhysBounds, physicalIsStale,
} from '../ledger-domain.mjs';

test('整月差与折旧建议按购入价曲线', ()=>{
  assert.equal(wholeMonthsBetween('2024-11-24','2026-11-24'), 24);
  assert.equal(wholeMonthsBetween('2024-11-25','2026-11-24'), 23);
  const cat = defaultPhysCatalog();
  const sug = suggestPhysical({
    physical:true, physCat:'phone', physMode:'depreciate', physRate:0.35,
    cost:4000, costDate:'2024-11-24', amount:4000, date:'2024-11-24',
  }, '2026-11-24', cat);
  assert.equal(sug.source, 'cost');
  assert.equal(sug.months, 24);
  assert.equal(sug.amount, 1690);
});

test('持平建议等于成本；增值有全局上限', ()=>{
  const cat = defaultPhysCatalog();
  const flat = suggestPhysical({
    physical:true, physCat:'home', physMode:'flat', physRate:0,
    cost:800000, costDate:'2015-05-20', amount:800000, date:'2025-12-05',
  }, '2026-11-24', cat);
  assert.equal(flat.amount, 800000);
  const up = suggestPhysical({
    physical:true, physCat:'watch', physMode:'appreciate', physRate:0.5,
    cost:10000, costDate:'2020-11-24', amount:10000, date:'2020-11-24',
  }, '2026-11-24', cat);
  assert.equal(up.amount, 20000); // 封顶购入价 × 2
  assert.equal(up.clamped, true);
});

test('无购入价时用上次估值；有购入价时不二次用 C 改价', ()=>{
  const cat = defaultPhysCatalog();
  const last = suggestPhysical({
    physical:true, physCat:'other', physMode:'depreciate', physRate:0.2,
    amount:10000, date:'2025-11-24',
  }, '2026-11-24', cat);
  assert.equal(last.source, 'last');
  assert.equal(last.months, 12);
  assert.equal(last.amount, 8000);
});

test('自定义品类上下限覆盖全局', ()=>{
  const cat = [{...defaultPhysCatalog().find(c=>c.id==='other'), minRule:{type:'ratio', value:0.4}}];
  const v = applyPhysBounds(100, 'depreciate', 1000, 1000, cat[0]);
  assert.equal(v, 400);
});

test('待确认清单：持平默认不勾选，折旧偏离勾选', ()=>{
  const catalog = defaultPhysCatalog();
  const accounts = [
    {id:'h', name:'房', physical:true, physCat:'home', physMode:'flat', physRate:0, cost:100, costDate:'2020-01-01', amount:100, date:'2020-01-01'},
    {id:'p', name:'手机', physical:true, physCat:'phone', physMode:'depreciate', physRate:0.35, cost:4000, costDate:'2024-11-24', amount:4000, date:'2024-11-24'},
  ];
  const pending = listPhysicalPending(accounts, {today:'2026-11-24', catalog, staleMonths:2});
  assert.equal(pending.find(p=>p.id==='h').defaultChecked, false);
  assert.equal(pending.find(p=>p.id==='p').defaultChecked, true);
});

test('待确认清单：无差且未陈旧的不出现', ()=>{
  const catalog = defaultPhysCatalog();
  const accounts = [
    {id:'m', name:'Mac', physical:true, physCat:'computer', physMode:'depreciate', physRate:0.1,
      cost:4955.3, costDate:'2026-10-24', amount:4955.3, date:'2026-10-24'},
  ];
  /* 今天相对购入日不足陈旧阈值，且用户已把估值写成建议价时，清单应为空 */
  const sug = suggestPhysical(accounts[0], '2026-11-24', catalog);
  accounts[0].amount = sug.amount;
  accounts[0].date = '2026-11-20';
  const pending = listPhysicalPending(accounts, {today:'2026-11-24', catalog, staleMonths:2});
  assert.equal(pending.length, 0);
});

test('待确认清单：无差但陈旧仍出现，且标记 remind', ()=>{
  const catalog = defaultPhysCatalog();
  const accounts = [
    {id:'h', name:'房', physical:true, physCat:'home', physMode:'flat', physRate:0,
      cost:100, costDate:'2020-01-01', amount:100, date:'2020-01-01', remind:false},
  ];
  const pending = listPhysicalPending(accounts, {today:'2026-11-24', catalog, staleMonths:2});
  assert.equal(pending.length, 1);
  assert.equal(pending[0].diff, 0);
  assert.equal(pending[0].stale, true);
  assert.equal(pending[0].defaultChecked, false);
  assert.equal(pending[0].remind, false);
});

test('购入价为 0 不走成本锚点，避免建议清零', ()=>{
  const catalog = defaultPhysCatalog();
  const sug = suggestPhysical({
    physical:true, physCat:'phone', physMode:'depreciate', physRate:0.35,
    cost:0, costDate:'2024-11-24', amount:5000, date:'2024-11-24',
  }, '2026-11-24', catalog);
  assert.equal(sug.source, 'last');
  assert.ok(sug.amount > 0);
  const pending = listPhysicalPending([{
    id:'g', name:'赠品', physical:true, physCat:'phone', physMode:'depreciate', physRate:0.35,
    cost:0, costDate:'2024-11-24', amount:5000, date:'2024-11-24',
  }], {today:'2026-11-24', catalog, staleMonths:2});
  assert.ok(pending[0].suggested > 0);
  assert.notEqual(pending[0].suggested, 0);
});

test('陈旧纪念日当天不算陈旧；缺 physRate 的持平可导入；months=0 不压成 0', ()=>{
  assert.equal(physicalIsStale({date:'2026-09-06'}, '2026-11-06', 2), false);
  assert.equal(physicalIsStale({date:'2026-09-05'}, '2026-11-06', 2), true);
  const data = normalizeData({
    v:1,
    accounts:[{id:'1', name:'房', cat:'固定资产', member:'我', amount:100, date:'2026-11-01',
      physical:true, physCat:'home', physMode:'flat'}],
    members:[{name:'我'}],
  });
  assert.equal(data.accounts[0].physRate, 0);
  const sug = suggestPhysical({
    physical:true, physMode:'depreciate', physRate:1.5,
    cost:1000, costDate:'2026-11-24', amount:1000, date:'2026-11-24',
  }, '2026-11-24');
  assert.equal(sug.amount, 1000);
});

test('无购入价折旧跟 physAnchor，不因 date 刷新而重置', ()=>{
  const catalog = defaultPhysCatalog();
  const a = {
    physical:true, physCat:'other', physMode:'depreciate', physRate:0.2,
    amount:10000, date:'2026-11-24', physAnchor:'2025-11-24',
  };
  const sug = suggestPhysical(a, '2026-11-24', catalog);
  assert.equal(sug.source, 'last');
  assert.equal(sug.months, 12);
  assert.equal(sug.amount, 8000);
  /* 盘点只刷 date、不改金额时，锚点仍决定月数 */
  const afterCheckin = {...a, date:'2026-11-24'};
  assert.equal(suggestPhysical(afterCheckin, '2026-11-24', catalog).months, 12);
});

test('normalizeData 接受实物字段与目录，剥掉非实物脏字段', ()=>{
  const data = normalizeData({
    v:1,
    accounts:[{
      id:'1', name:'电脑', cat:'固定资产', member:'我', amount:3000, date:'2026-11-01',
      physical:true, physCat:'computer', physMode:'depreciate', physRate:0.2, cost:5000, costDate:'2025-11-01',
    },{
      id:'2', name:'现金', cat:'现金', member:'我', amount:100, date:'2026-11-01',
      physical:false, physCat:'should-drop',
    }],
    members:[{name:'我'}],
    physCatalog:[{id:'custom-lens', name:'镜头', defaultMode:'depreciate', defaultRate:0.15, builtin:false, maxRule:{type:'ratio', value:1.2}}],
  });
  assert.equal(data.accounts[0].physical, true);
  assert.equal(data.accounts[0].cost, 5000);
  assert.equal(data.accounts[1].physical, undefined);
  assert.equal(data.accounts[1].physCat, undefined);
  assert.ok(data.physCatalog.some(c=>c.id==='custom-lens'));
  assert.ok(data.physCatalog.some(c=>c.id==='home' && c.builtin));
  assert.equal(physRateFromTier('depreciate','fast'), 0.35);
});

test('负债不能标实物', ()=>{
  assert.throws(()=>normalizeData({
    v:1,
    accounts:[{id:'d', name:'贷', cat:'负债', member:'我', amount:1, date:'2026-11-01', isDebt:true, physical:true, physCat:'car', physMode:'depreciate', physRate:0.2}],
    members:[{name:'我'}],
  }), /负债/);
});

test('持平不拿购入价当建议值：自住房不会被建议回八年前的成交价', ()=>{
  const today='2026-12-07';
  const home={id:'h',name:'自住房',physical:true,physCat:'home',physMode:'flat',physRate:0,
    cost:811845,costDate:'2015-05-20',amount:1850000,date:'2026-11-20',inNet:true,remind:false};
  const sug=suggestPhysical(home,today);
  assert.ok(sug.amount===1850000, 'flat 建议应等于当前估值，实际 '+sug.amount);
  assert.ok(!/个月/.test(sug.label), '持平不该显示月数：'+sug.label);
  const pend=listPhysicalPending([home],{today,catalog:null});
  assert.ok(pend.length===0, '持有价但估值未变的持平账户不该挂在待确认清单里');
  /* 对照：折旧仍按购入价起步，别把这条修复带偏 */
  const car={id:'c',name:'车',physical:true,physCat:'car',physMode:'depreciate',physRate:0.2,
    cost:200000,costDate:'2023-12-07',amount:120000,date:'2026-11-20'};
  assert.ok(suggestPhysical(car,today).amount===102400,'折旧仍按购入价曲线，实际 '+suggestPhysical(car,today).amount);
});
