import {readFile,writeFile,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Exercise the actual shared bootstrap and UI in two independent documents.
// Only the HTTP transport is replaced; real crypto / disk / auth are tested by
// server.test.mjs. No loopback socket or real browser storage is needed.
const domain=(await readFile('ledger-domain.mjs','utf8')).replaceAll('export ','');
const client=(await readFile('shared-client.js','utf8')).replace("location.protocol==='file:'",'false');
const source=await readFile('jiadi-ui.html','utf8');
const html=source.replace('<script src="./shared-client.js"></script>','<script>'+client+'</script>');
const runner=`
const output=document.querySelector('#results'), frames=[];let passed=0,failed=0;
const log=text=>{const row=document.createElement('div');row.textContent=text;output.appendChild(row);};
const equal=(a,b)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw new Error(JSON.stringify(a)+' != '+JSON.stringify(b));};
const check=(value,message)=>{if(!value)throw new Error(message);};
const clone=o=>JSON.parse(JSON.stringify(o));
let ledger={v:1,accounts:[{id:'cash',name:'共享现金',cat:'现金',member:'我',amount:100,prev:100,date:'2026-11-06'}],members:[{name:'我'}],archived:[],snapshots:[]},revision=0,logs=[],password='abc123',uncertain=false,denySave=false,exportCalls=0,expired=false,notifySaved=null,notifyTests=0;
window.transport=async(path,options={})=>{
  const input=options.body?JSON.parse(options.body):{},method=options.method||'GET';let status=200,data;
  if(expired)return {ok:false,status:401,async json(){return {error:'请登录共享账本'};}};
  if(path==='/api/session')data={initialized:true,authenticated:true,csrf:'test-csrf'};
  else if(path==='/api/ledger'&&method==='GET')data={ledger,revision,logs};
  else if(path==='/api/ledger'){
    if(denySave){status=500;data={error:'模拟磁盘写入失败'};}
    else if(input.revision!==revision){status=409;data={error:'账本已在其他设备修改，请刷新后重新录入'};}
    else{ledger=clone(input.ledger);revision++;if(input.clearLogs)logs=[];data={ledger,revision,logs};if(uncertain){uncertain=false;throw new Error('模拟响应中断');}}
  }else if(path==='/api/log'){logs=method==='DELETE'?[]:[{t:'测试',act:input.act,obj:input.obj},...logs];data={logs};}
  else if(['/api/verify','/api/export','/api/password'].includes(path)){
    if((path==='/api/password'?input.oldPassword:input.password)!==password){status=401;data={error:'密码不正确'};}
    else if(path==='/api/password'){password=input.password;data={ok:true};}
    else if(path==='/api/export'){exportCalls++;data={format:'jiadi.encrypted',v:1,testContent:input.ledgerBackup?JSON.stringify(ledger):input.content,testName:input.name};}
    else data={ok:true};
  }else if(path==='/api/notify'){
    if(method==='PUT'){ notifySaved=input; data={ok:true,enabled:!!input.enabled,cron:input.cron,activeChannels:2,channels:{},items:[]}; }
    else data={
      enabled:true, cron:'0 9 * * *', cronDescription:'每天 09:00', sendWhenNothing:false, activeChannels:2,
      next:[new Date(Date.now()+3600000).toISOString()],
      channels:{wechat:'https://qyapi.weixin.qq.com/…b00a'},
      items:[{key:'wechat',value:'https://qyapi.weixin.qq.com/…b00a',enabled:true},
             {key:'pushplus',value:'{"token":"••"}',enabled:false}],
      channelsMeta:[{key:'wechat',name:'企业微信（群机器人）',kind:'url',need:[]},
                    {key:'pushplus',name:'PushPlus',kind:'json',need:['token']},
                    {key:'feishu',name:'飞书（群机器人）',kind:'url',need:[]}],
      lastRun:{minute:'2026-11-23T09:00',at:'2026-11-23T09:00:00.000Z',ok:false,skipped:false,attempts:1,
        results:[{channel:'企业微信（群机器人）',ok:false,detail:'HTTP 500 boom'}]}
    };
  }else if(path==='/api/notify/test'){
    notifyTests++; data={ok:true,results:[{channel:'企业微信（群机器人）',ok:true,detail:''}]};
  }else if(path==='/api/decrypt'){
    if(input.password!=='backup1'){status=400;data={error:'备份密码不正确，或文件已损坏'};}
    else data={name:input.backup.name||'backup.json',content:input.backup.content||JSON.stringify(ledger)};
  }else{status=404;data={error:'未定义的测试接口 '+path};}
  return {ok:status<400,status,async json(){return clone(data);}};
};
const domain=${JSON.stringify(domain)},html=${JSON.stringify(html)};
async function create(){
  const frame=document.createElement('iframe');frame.style.cssText='width:720px;height:900px';document.querySelector('#frames').appendChild(frame);frames.push(frame);
  const header='<script>window.JIADI_DOMAIN=(()=>{'+domain+';return {normalizeData,suggestPhysical,listPhysicalPending,defaultPhysCatalog,physRateFromTier,physTierFromRate,physicalIsStale,PHYS_MODES,BUILTIN_PHYS_CATALOG};})();window.fetch=(...args)=>parent.transport(...args);history.replaceState=()=>{};<'+'/script>';
  frame.srcdoc=header+html;
  for(let i=0;i<100;i++){await new Promise(r=>setTimeout(r,20));try{if(frame.contentWindow.eval('typeof S!=="undefined"'))break;}catch{}}
  const ev=async code=>{const value=await frame.contentWindow.eval(code);await new Promise(r=>setTimeout(r,0));return value;};
  await ev('markOnboarded();hideOnb()');return ev;
}
async function test(name,fn){try{await fn();passed++;log('PASS '+name);}catch(e){failed++;log('FAIL '+name+' '+e.stack);}}
const a=await create(),b=await create();
await test('independent clients start from the same authoritative ledger',async()=>{equal(await a('TOT().N'),100);equal(await b('TOT().N'),100);});
await test('asset writes never go into browser localStorage',async()=>{
  await a("window.testSet=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key===DB_KEY)throw new Error('assets must not be local');return window.testSet.call(this,key,value);}");
  await a("(async()=>{accountDrawer('cash');$('#quickVal').value='120';await $('#quickSave').onclick();})()");equal(ledger.accounts[0].amount,120);equal(await a('TOT().N'),120);
});
await test('a stale client refuses to overwrite the newer shared balance',async()=>{
  await b("(async()=>{accountDrawer('cash');$('#quickVal').value='130';await $('#quickSave').onclick();})()");equal(ledger.accounts[0].amount,120);equal(await b('TOT().N'),100);check((await b("$('#toast').textContent")).includes('其他设备'),'missing conflict explanation');
});
await test('refresh replaces local state, then the other client can safely save',async()=>{
  await b("document.querySelector('#sharedStatus button').onclick()");equal(await b('TOT().N'),120);
  await b("(async()=>{accountDrawer('cash');$('#quickVal').value='140';await $('#quickSave').onclick();})()");equal(ledger.accounts[0].amount,140);
});
await test('server write errors roll back the UI and do not report success',async()=>{
  await a("document.querySelector('#sharedStatus button').onclick()");denySave=true;
  try{await a("(async()=>{accountDrawer('cash');$('#quickVal').value='999';await $('#quickSave').onclick();})()");equal(await a('TOT().N'),140);equal(ledger.accounts[0].amount,140);check((await a("$('#toast').textContent")).includes('保存失败'),'missing save failure');}finally{denySave=false;}
});
await test('a lost save response requires refresh and reconciles committed server data',async()=>{
  uncertain=true;await a("(async()=>{accountDrawer('cash');$('#quickVal').value='150';await $('#quickSave').onclick();})()");equal(ledger.accounts[0].amount,150);
  const result=await a("({amount:TOT().N,uncertain:uncertainSave,message:$('#toast').textContent,revision:SHARED.revision})");
  check(result.amount===140||(result.amount===150&&!result.uncertain&&result.revision===revision),JSON.stringify(result));
  /* 现在保存结果未确认时会立刻向服务端对账：真写进去了就自动应用远端并提示「对账完成」，
     真没写进去才停在「未确认」。两种文案都算告知了用户，但必须二选一出现。 */
  const outcome = await a("$('#toast').textContent");
  check(/未确认|对账完成/.test(outcome), 'missing uncertain/reconcile outcome: '+outcome);await a("document.querySelector('#sharedStatus button').onclick()");equal(await a('TOT().N'),150);
});
await test('export cancellation and wrong passwords create no downloadable plaintext',async()=>{
  await a("window.downloaded=[];saveDownload=(blob,name)=>downloaded.push({blob,name});void exportJSON()");equal(await a('downloaded.length'),0);
  await a("$('#modalCancel').click()");equal(exportCalls,0);equal(await a('downloaded.length'),0);
  await a("void exportCSV()");await a("(async()=>{$('#modalInput').value='wrong';await $('#modalOk').onclick();})()");equal(await a('downloaded.length'),0);check((await a("$('#modalErr').textContent")).includes('密码不正确'),'missing password error');await a("$('#modalCancel').click()");
});
await test('correct shared password creates only encrypted JSON and CSV envelopes',async()=>{
  for(const fn of ['exportJSON','exportCSV']){
    await a('void '+fn+'()');await a("(async()=>{$('#modalInput').value='abc123';await $('#modalOk').onclick();})()");
    check(await a("downloaded.at(-1).name.endsWith('.encrypted.json')"),'unencrypted file suffix');equal(await a("downloaded.at(-1).blob.text().then(JSON.parse).then(x=>x.format)"),'jiadi.encrypted');
  }equal(exportCalls,2);
});
await test('cancelling an in-flight export does not download after its response arrives',async()=>{
  const original=window.transport;let release;
  window.transport=async(path,options)=>{if(path==='/api/export')await new Promise(r=>release=r);return original(path,options);};
  const count=await a('downloaded.length');await a("void exportJSON();$('#modalInput').value='abc123';void $('#modalOk').onclick()");
  for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,10));
  check(!!release,'export request did not start');await a("$('#modalCancel').click()");release();await new Promise(r=>setTimeout(r,40));equal(await a('downloaded.length'),count);window.transport=original;
});
/* 加密备份的两条真实入口：v0.5.5 起是 importLedger（导入）与 decryptFile（解密下载），旧的 unlockBackup 已不存在 */
async function pickOnce(envelope){
  const code="(()=>{window.__pick=window.__pick||pickJsonFile;pickJsonFile=cb=>{setTimeout(()=>cb("+JSON.stringify(envelope)+"),0);};return true;})()";
  await a(code);
}
const ledgerBackup={format:'jiadi.encrypted',name:'household.json',content:JSON.stringify({v:1,accounts:[{id:'cash',name:'共享现金',cat:'现金',member:'我',amount:777,prev:777,date:'2026-11-06',inNet:true,remind:true}],members:[{name:'我',color:'#2F4B6E'}],archived:[],snapshots:[]})};
await test('encrypted ledger import validates password before presenting overwrite confirmation',async()=>{
  await pickOnce(ledgerBackup);await a('void importLedger()');await a('new Promise(r=>setTimeout(r,60))');
  await a("(async()=>{$('#modalInput').value='wrong';await $('#modalOk').onclick();})()");
  check((await a("$('#modalErr').textContent")).includes('备份密码'),'missing decrypt error');
  equal(await a('TOT().N'),150);                                  // 密码错：一个数字都不许动
  await a("(async()=>{$('#modalInput').value='backup1';await $('#modalOk').onclick();})()");
  check((await a("$('#modalTitle').textContent")).includes('导入账本'),'decrypt did not reach the overwrite confirmation');
  equal(await a('TOT().N'),150);                                  // 出现确认框时还没覆盖
  await a("$('#modalCancel').click()");equal(await a('TOT().N'),150);
});
await test('encrypted CSV decrypts to its original downloadable spreadsheet',async()=>{
  const before=await a('TOT().N');
  await pickOnce({format:'jiadi.encrypted',name:'accounts.csv',content:'名称,余额'});
  await a('void decryptFile()');await a('new Promise(r=>setTimeout(r,60))');
  await a("(async()=>{$('#modalInput').value='backup1';await $('#modalOk').onclick();})()");
  equal(await a('downloaded.at(-1).name'),'accounts.csv');
  equal(await a('TOT().N'),before);                               // 解密下载绝不动账本
  await a("pickJsonFile=window.__pick");
});
await test('shared reports use encrypted export rather than bypassing the password with print',async()=>{
  await a("show('report');$('#rpPrint').click()");check((await a("$('#modalTitle').textContent")).includes('加密导出'),'report export bypassed password');await a("$('#modalCancel').click()");
});
await test('shared password verification and change are used for the privacy lock',async()=>{
  await a("(async()=>{await setPin('new234','abc123');lockOn();askUnlock();$('#modalInput').value='abc123';await $('#modalOk').onclick();})()");equal(await a('S.privacy'),true);
  await a("(async()=>{$('#modalInput').value='new234';await $('#modalOk').onclick();})()");equal(await a('S.privacy'),false);equal(password,'new234');
});
await test('notify drawer lists rows, keeps masked secrets and saves row edits',async()=>{
  await a('(async()=>{await notifyDrawer();})()');
  equal(await a("$('#drawerTitle').textContent"),'提醒推送');
  equal(await a("$('#notifyChBody').children.length"),2,'应渲染两行渠道');
  equal(await a("$('#notifyChBody').children[0].querySelector('select').value"),'wechat');
  /* 关掉的行要有 is-off 标记，且掩码值原样回显 */
  equal(await a("$('#notifyChBody').children[1].classList.contains('is-off')"),true);
  check((await a("$('#notifyChBody').children[0].querySelector('input.sel').value")).includes('…'),'掩码要回显给用户');
  check((await a("$('#drawerBody').textContent")).includes('HTTP 500 boom'),'失败原因要显示出来');
  /* 新增一行 + 保存 */
  await a("$('#notifyAddCh').click()");
  equal(await a("$('#notifyChBody').children.length"),3);
  /* 新行填上飞书地址（空行保存时会被跳过，这是设计如此） */
  await a("(()=>{const tr=$('#notifyChBody').children[2];const sel=tr.querySelector('select');sel.value='feishu';sel.dispatchEvent(new Event('change'));tr.querySelector('input.sel').value='https://open.feishu.cn/open-apis/bot/v2/hook/xyz';return true;})()");
  await a("(async()=>{await $('#notifySave').onclick();})()");
  check(notifySaved,'保存必须打到服务端');
  equal(notifySaved.items.length,3);
  equal(notifySaved.items[2].key,'feishu');
  check(String(notifySaved.items[0].value).includes('…'),'掩码行原样提交，服务端据此保留旧值');
  equal(notifySaved.cron,'0 9 * * *');
  /* 试发 */
  await a('(async()=>{await notifyDrawer();})()');
  await a("(async()=>{await $('#notifyTest').onclick();})()");
  equal(notifyTests,1,'试发应打一次');
  check((await a("$('#toast').textContent")).includes('试发成功'),'成功要有提示');
  await a("$('#drawerClose2').click()");
});
await test('session expiry hides the ledger and closes any amount-bearing drawer',async()=>{
  await a("accountDrawer('cash')");expired=true;await a("SHARED.request('/api/ledger').catch(()=>{})");
  equal(await a("document.querySelector('.app').hidden"),true);equal(await a("$('#drawer').classList.contains('on')"),false);equal(await a("getComputedStyle($('#tabbar')).display"),'none');
});
log(passed+' passed, '+failed+' failed');document.title=(failed?'FAIL: ':'PASS: ')+passed+' shared tests'+(failed?' / '+failed+' failed':'');
`;
const dir=await mkdtemp(join(tmpdir(),'jiadi-shared-browser-')),path=join(dir,'runner.html');
await writeFile(path,`<!doctype html><meta charset="utf-8"><title>共享账本回归</title><h1>共享账本浏览器测试</h1><pre id="results" style="white-space:pre-wrap"></pre><div id="frames"></div><script type="module">${runner.replaceAll('</script','<\\/script')}</script>`);
console.log(path);
// 自证：用无头 Chrome 打开 runner.html，按 <title> 判定通过与否（CI 必须过；没有浏览器时直接报错退出）
let dom='';
try{
  const {chromeBinary}=await import('./browser.mjs');
  const {execFileSync}=await import('node:child_process');
  dom=execFileSync(chromeBinary(),['--headless=new','--disable-gpu','--no-sandbox','--allow-file-access-from-files','--virtual-time-budget=60000','--dump-dom','file://'+path],{encoding:'utf8',maxBuffer:64*1024*1024,stdio:['ignore','pipe','ignore']});
}catch(e){
  console.error('共享账本用例需要浏览器，但启动失败：'+String((e&&e.message)||e).split('\n')[0]);
  console.error('已生成的 runner 可手动打开：'+path);
  process.exit(1);
}
const title=(dom.match(/<title>([^<]*)<\/title>/)||[])[1]||'';
const results=(dom.match(/<pre id="results"[^>]*>([\s\S]*?)<\/pre>/)||[])[1]||'';
if(!title.startsWith('PASS:')){
  console.error('共享账本浏览器用例未全通过：'+(title||'未写出标题'));
  console.error(results.replace(/<[^>]+>/g,'').trim().slice(-1500));
  process.exit(1);
}
console.log(title);
