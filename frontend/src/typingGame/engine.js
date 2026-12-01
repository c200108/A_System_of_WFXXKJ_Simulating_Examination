/**
 * 打字闯关游戏引擎（2.30.0）：拼图、登山闯关 / 古迹奔跑、赛车、打魔王四个游戏。
 *
 * 只读打字页给它的数（原文、已输入内容、难度、限时、目标速度），自己算连击、过关星级、画面，
 * 不碰计分 —— 成绩还是服务端算。游戏画面的结构在 components/typing/TqGame.vue，样式在 typingGame/game.css，
 * 素材在 public/typing-game/。three.js 能用就上「特效版」（WebGL），前几秒平均帧数低于 20 自动换「普通版」（Canvas 2D）。
 *
 * 用法：const g = createTypingGame(根元素, { THREE, assetBase, quality, skin, games, onPick, onQuality })
 *   g.prepare({ mode, diff, limit, targetSpeed, starBase }) 没开始时更新底栏
 *   g.start({ ...同上, target })   开练
 *   g.input(已输入内容)             每次输入
 *   g.end()                         正常结束（到点或打完）
 *   g.abort()                       作废，不弹结算
 *   g.setGames(列表, 当前id) / g.setSkin / g.setQuality / g.resize / g.destroy
 *
 * 下面的画图、粒子、拼图的代码来自方案演示，没有逐行重写。
 * v2（2.32.0）：古迹奔跑、赛车、打魔王是 Three.js 程序化雕塑 3D（v3d/），不用图片；三档画质都是 3D，只有建不起 WebGL 上下文才用 Canvas 2D 透视版。
 *   原来的贴图版（v1：登山闯关、极速赛道、勇者斗魔王）保留，画面左下角 ‹ › 两版切换：g.setVer('v1'|'v2')，切换后回调 opts.onVer
 *   g.setPlayer(姓名, 性别) 头顶姓名牌、专属配色、角色形象（男生 / 女生 / 空 = 小熊）
 */
/* eslint-disable */
import { createV3D, hasWebGL as v3dHasWebGL } from './v3d/index'
export function createTypingGame(root, opts = {}) {

let THREE = opts.THREE || null;  // 可以先空着：先用普通版画面开玩，three.js 下载完再 upgradeGL() 换成特效版
const assetBase = opts.assetBase || '/typing-game/';
const $ = id => (id === 'gframe' ? root : root.querySelector(`[data-tg="${id}"]`));
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let alive=true,assetsReady=false;
// 高版本浏览器（opts.hi）画得更清楚、粒子更多；老浏览器保持原来的量，免得卡
const PR_CAP=opts.hi?2:1.5,PART_CAP=opts.hi?900:520;
const S={mode:'english',diff:'简单',limit:3,running:false,ended:false,target:'',typed:'',start:0,elapsed:0,
  combo:0,maxCombo:0,recent:[],missAt:new Set(),seg:0,segStart:{t:0,typed:0,correct:0},stars:[],segStats:[],gameId:null,hits:0,misses:0,targetSpeed:60,starBase:68};
const cfg={games:[]};
const PICS={random:'随机',forest:'森林野餐',sea:'海底世界',space:'太空探险'};
function target(){return S.targetSpeed||60}
function correctCount(){const t=S.target,v=S.typed;let c=0;for(let i=0;i<Math.min(v.length,t.length);i++)if(v[i]===t[i])c++;return c}
function stats(){
  const c=correctCount(),n=S.typed.length,mins=S.elapsed/60,lim=S.limit*60;
  return {correct:c,typed:n,acc:n?c/n:1,speed:mins>0.02?c/mins:0,prog:S.target?Math.min(1,n/S.target.length):0,
    left:Math.max(0,lim-S.elapsed),leftFrac:Math.max(0,1-S.elapsed/lim),target:target(),combo:S.combo,base:S.starBase,
    rollAcc:S.recent.length?S.recent.filter(Boolean).length/S.recent.length:1,elapsed:S.elapsed,len:S.target.length||1,running:S.running,ended:S.ended};
}
const tierOf=c=>c>=40?3:c>=20?2:c>=10?1:0;
const TIER_NAME=['','手感火热','势如破竹','无人能挡'];
const fmt=s=>{s=Math.max(0,Math.ceil(s));return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')};
const RC=119.38;function ring(id,f,st){const e=$(id),v=Math.max(0,Math.min(1,f));e.style.strokeDashoffset=RC*(1-v);const g=e.closest('.gauge');g.dataset.st=st;g.style.setProperty('--f',v)}

function renderDock(){
  const s=stats();
  $('h-speed').textContent=Math.round(s.speed);$('h-acc').textContent=Math.round(s.acc*100)+'%';
  $('h-prog').textContent='第'+Math.min(4,Math.floor(s.prog*4)+1)+'关 · '+Math.round(s.prog*100)+'%';$('h-left').textContent=fmt(s.left);
  $('h-tgt').textContent=s.target;
  ring('hb-speed',s.speed/s.target/1.5,s.speed>=s.target?'ok':'norm');ring('hb-acc',s.acc,s.acc*100<s.base?'warn':'ok');
  ring('hb-left',s.leftFrac,s.leftFrac<.1?'bad':s.leftFrac<.3?'warn':'norm');$('hb-prog').style.width=s.prog*100+'%';
}
function checkSeg(){
  const s=stats();
  while(S.seg<4&&s.prog>=(S.seg+1)/4-1e-9){
    const dt=(S.elapsed-S.segStart.t)/60,dc=s.correct-S.segStart.correct,dn=s.typed-S.segStart.typed;
    const acc=dn?dc/dn*100:100,spd=dt>0?dc/dt:0;
    let st=1;if(acc>=s.base&&spd>=s.target*.8)st=2;if(acc>=s.base+12&&spd>=s.target)st=3;
    S.stars.push(st);S.segStats.push({acc:Math.round(acc),spd:Math.round(spd)});S.seg++;S.segStart={t:S.elapsed,typed:s.typed,correct:s.correct};
    game().onStage?.(S.seg,st);
    toast(`<b>${S.seg<4?'第 '+S.seg+' 关':'终点'}</b><span class="s">${'★'.repeat(st)}${'☆'.repeat(3-st)}</span><span>速度 ${Math.round(spd)} · 正确率 ${Math.round(acc)}%</span>`);
    R.ripple(W/2,H/2,1.2,Math.hypot(W,H)*.7);FX.shake=6;
    renderStars();
  }
}
function renderStars(){
  let h='';for(let i=0;i<4;i++){const st=S.stars[i];h+=`<div class="node ${st?'got':''}" style="left:${(i+1)*25}%" title="${i<3?'第'+(i+1)+'关':'终点'}">${i<3?i+1:'终'}<span class="st">${st?'★'.repeat(st)+'☆'.repeat(3-st):'☆☆☆'}</span></div>`}
  $('stars').innerHTML=h;
}

/* ---------- 游戏选择（列表由后台配置，打字页传进来） ---------- */
function syncChips(){
  const list=cfg.games;
  if(!list.find(g=>g.id===S.gameId))S.gameId=list[0]?.id;
  $('gchips').innerHTML=list.map(g=>`<button type="button" class="gchip ${g.id===S.gameId?'on':''}" data-id="${g.id}" ${S.running?'disabled':''}>${esc(chipName(g))}</button>`).join('');
  syncVer();
}
$('gchips').onclick=e=>{const b=e.target.closest('.gchip');if(!b||S.running)return;S.gameId=b.dataset.id;const g=cfg.games.find(x=>String(x.id)===S.gameId);if(g)S.gameId=g.id;syncChips();hideSettle();clearRun();resetGame();opts.onPick?.(S.gameId)};
// 上一局结束后换游戏：清掉上一局的进度，新游戏从起点开始（底栏也归零）
function clearRun(){if(S.running)return;Object.assign(S,{typed:'',ended:false,elapsed:0,combo:0,seg:0,stars:[],segStats:[],missAt:new Set(),recent:[]});renderStars();renderDock()}
function curGameCfg(){return cfg.games.find(x=>x.id===S.gameId)||cfg.games[0]||{tpl:'pixel',pic:'random'}}
// 两版画面：v1 = 2.31.0 贴图版（登山闯关），v2 = 3D 版（古迹奔跑）；拼图两版一样。画面左下角 ‹ › 切换，没在练习时才能切
let ver=opts.ver==='v1'?'v1':'v2';
function gameSet(){return ver==='v1'?GAMES1:GAMES}
function game(){return gameSet()[curGameCfg()?.tpl]||pixel}
// 登山闯关 / 古迹奔跑是同一个游戏位（tpl climb）：名字跟着版本走；老师在后台改过的名字照用
function chipName(g){return g.tpl==='climb'&&(g.name==='登山闯关'||g.name==='古迹奔跑')?(ver==='v1'?'登山闯关':'古迹奔跑'):g.name}
function syncVer(){const el=$('gver');if(!el)return;el.querySelector('span').textContent=ver;el.querySelectorAll('button').forEach(b=>{b.disabled=S.running});el.classList.toggle('lock',S.running)}
function setVer(v){v=v==='v1'?'v1':'v2';if(v===ver||S.running)return;ver=v;syncChips();syncVer();hideSettle();clearRun();resetGame();opts.onVer?.(ver)}
$('gver').onclick=e=>{e.stopPropagation();const b=e.target.closest('button');if(!b||S.running)return;setVer(ver==='v1'?'v2':'v1')};
function resetGame(keepPic){
  const tpl=gameSet()[curGameCfg()?.tpl]?curGameCfg().tpl:'pixel';
  if(tpl==='pixel'&&!(keepPic===true&&pixel.forceKey)){const c=curGameCfg();let k=c.pic||'random';
    if(k==='random'){const all=Object.keys(PICS).filter(x=>x!=='random');
      // 母版随机：打开时在全部图里随机抽；开局时在已下好的图里随机（不用等下载），尽量不和上一局同一张。
      // 第一张下好后，后台把其余的图逐张预先下好，这样后面几局每张图都有机会抽到。
      let pool=keepPic==='start'?all.filter(x=>IMG['pic-'+x]):all;if(!pool.length)pool=all;
      const fresh=pool.filter(x=>x!==pixel.lastKey);if(fresh.length)pool=fresh;
      k=pool[Math.random()*pool.length|0];
      if(!pixel.prefetching){pixel.prefetching=new Set();setTimeout(function next(){if(!alive)return;const more=all.filter(x=>!IMG['pic-'+x]&&!pixel.prefetching.has(x));if(more.length){pixel.prefetching.add(more[0]);loadImg('pic-'+more[0]).then(()=>setTimeout(next,800))}},2500)}}
    pixel.forceKey=k}
  const need=assetsFor(tpl,pixel.forceKey).concat(COMMON_ASSETS).filter(n=>!IMG[n]);
  if(need.length||!baseReady){
    // 这个游戏的图还没下完：先显示「素材加载中」，下完再开局（打字照常，不受影响）
    assetsReady=false;$('loading').hidden=false;const tok=++loadTok;
    Promise.all([baseLoad,loadSet(need)]).then(()=>{if(!alive||tok!==loadTok)return;assetsReady=true;$('loading').hidden=true;resize();resetGame(true)});
    return;
  }
  FX.reset();R.clearFx();$('fx').innerHTML='';$('toast').hidden=true;syncRenderer();game().reset?.();updateCombo(true)}
let loadTok=0,baseReady=false,baseLoad=null;

/* ================= 反馈：DOM 层（飘字、横幅、提示、连击、结算） ================= */
function floatText(txt,x,y,cls=''){const d=document.createElement('div');d.className='fl '+cls;d.textContent=txt;d.style.left=x+'px';d.style.top=y+'px';$('fx').appendChild(d);setTimeout(()=>d.remove(),1000);if($('fx').childElementCount>40)$('fx').firstChild.remove()}
function banner(txt,bad){const b=$('banner');b.textContent=txt;b.classList.toggle('bad',!!bad);b.classList.remove('show');void b.offsetWidth;b.classList.add('show')}
let toastT=0;function toast(html){const t=$('toast');t.innerHTML=html;t.hidden=false;t.style.animation='none';void t.offsetWidth;t.style.animation='';clearTimeout(toastT);toastT=setTimeout(()=>t.hidden=true,2200)}
function setBar(label,frac,color,right=''){$('gbarL').textContent=label;$('gbarF').style.width=Math.max(0,Math.min(1,frac))*100+'%';$('gbarF').style.background=color;$('gbarR').textContent=right}
let lastTier=0;
function updateCombo(reset){
  const c=$('combo');if(reset||S.combo<3){c.hidden=true;lastTier=0;return}
  c.hidden=false;$('comboN').textContent=S.combo;const t=tierOf(S.combo);c.className='combo t'+t;
  $('comboT').textContent=t?TIER_NAME[t]:'连击';c.classList.remove('pop');void c.offsetWidth;c.classList.add('pop');
  if(t>lastTier&&t>0){banner(TIER_NAME[t]+'！');R.ripple(W/2,H/2,1.4,Math.hypot(W,H)*.6);FX.shake=5}
  lastTier=t;
}
function onHitCommon(){updateCombo();game().onHit?.(S.combo)}
function onMissCommon(lost,pos){if(lost>=10)floatText('连击中断',W/2,H*.3,'bad');updateCombo();R.flashEdge();FX.shake=Math.max(FX.shake,4);game().onMiss?.(pos)}
function mood(s){
  const m=$('mood');let t,c;
  if(!s.running&&!s.ended){t='准备出发';c='b'}
  else if(s.ended){t=s.prog>=1?'通关':'下次再快一点';c=s.prog>=1?'g':'y'}
  else if(s.typed<6){t='热身中';c='b'}
  else if(s.rollAcc*100<s.base){t='先求准确，别着急';c='r'}
  else if(s.speed>=s.target*1.5&&s.rollAcc*100>=s.base+12){t='超神手速';c='g'}
  else if(s.speed>=s.target&&s.rollAcc*100>=s.base+12){t='火力全开';c='g'}
  else if(s.speed>=s.target*.8){t='稳步前进';c='g'}
  else{t='再快一点';c='y'}
  if(s.running&&s.leftFrac<.1){t+=' · 时间快到了';c='r'}
  m.textContent=t;m.className='mood '+c;
}
// 结束框的总评：一共 3 颗星，按整局的正确率、速度定，标准和每关的星一样（打了字最少 1 颗，乱打也是 1 颗；一个字没打是 0 颗）
function finalStars(s){
  if(!s.typed)return 0;
  const acc=s.acc*100;
  return acc>=s.base+12&&s.speed>=s.target?3:acc>=s.base&&s.speed>=s.target*.8?2:1;
}
function showSettle(s,win){
  if(S.running)return;
  const total=finalStars(s),g=game(),badges=[];
  if(S.misses===0&&s.typed>20)badges.push('零失误');
  if(s.speed>=s.target*1.5)badges.push('闪电手');
  if(S.maxCombo>=40)badges.push('连击王');
  if(win&&total>=3)badges.push('全能高手');
  if(!win&&s.prog>=.5)badges.push('坚持到底');
  const extra=g.settleExtra?.(win)||'';
  $('settle').innerHTML=`<div class="card2 pnl"><h4>${win?(g.winTitle||'通关！'):S.elapsed>=S.limit*60-.5?'时间到':'练习结束'}</h4>${extra}
    <div class="big">${'★'.repeat(total)}<span class="off">${'★'.repeat(3-total)}</span></div>
    <div class="row"><div>速度<b>${Math.round(s.speed)}</b></div><div>正确率<b>${Math.round(s.acc*100)}%</b></div><div>最长连击<b>${S.maxCombo}</b></div><div>到达<b>${win?'终点':'第'+Math.min(4,S.seg+1)+'关'}</b></div></div>
    ${badges.length?`<div class="badges">${badges.map(b=>`<span class="badge">${b}</span>`).join('')}</div>`:'<div style="height:8px"></div>'}
    <button class="gbtn" data-tg="settleClose">好的</button><div class="peektip">点画面空白处收起，看完整画面</div></div><div class="pnl peekhint">点画面显示成绩</div>`;
  const el=$('settle');el.classList.remove('peek');el.hidden=false;settled=true;
  // 「好的」只是先把成绩框收起来，点画面还能再叫出来
  $('settleClose').onclick=e=>{e.stopPropagation();el.classList.add('peek')};
}
// 结束后点画面：收起 / 再显示成绩框，方便看完整的最终画面（右上角按钮、成绩框本身不算）
let settled=false;
function hideSettle(){settled=false;const el=$('settle');el.hidden=true;el.classList.remove('peek')}
$('gwrap').addEventListener('click',e=>{if(!settled||S.running||e.target.closest('.card2,.ov-top'))return;$('settle').classList.toggle('peek')});

/* ================= 素材 ================= */
const IMG={};
function mk(w,h,fn){const c=document.createElement('canvas');c.width=w;c.height=h;fn(c.getContext('2d'),w,h);return c}
function genTextures(){
  IMG.white=mk(4,4,(x)=>{x.fillStyle='#fff';x.fillRect(0,0,4,4)});
  IMG.dot=mk(64,64,(x)=>{const g=x.createRadialGradient(32,32,0,32,32,32);g.addColorStop(0,'rgba(255,255,255,1)');g.addColorStop(.35,'rgba(255,255,255,.6)');g.addColorStop(1,'rgba(255,255,255,0)');x.fillStyle=g;x.fillRect(0,0,64,64)});
  IMG.ring=mk(128,128,(x)=>{x.strokeStyle='#fff';x.lineWidth=7;x.beginPath();x.arc(64,64,56,0,7);x.stroke();const g=x.createRadialGradient(64,64,20,64,64,60);g.addColorStop(0,'rgba(160,220,255,0)');g.addColorStop(1,'rgba(160,220,255,.45)');x.fillStyle=g;x.fill()});
  IMG.slash=mk(256,256,(x)=>{const g=x.createLinearGradient(0,0,256,0);g.addColorStop(0,'rgba(255,255,255,0)');g.addColorStop(.6,'rgba(200,235,255,.95)');g.addColorStop(1,'#fff');x.fillStyle=g;x.beginPath();x.arc(128,128,118,-1.3,1.3);x.arc(98,128,96,1.25,-1.25,true);x.fill()});
  IMG.shine=mk(128,8,(x)=>{const g=x.createLinearGradient(0,0,128,0);g.addColorStop(0,'rgba(255,255,255,0)');g.addColorStop(.5,'rgba(255,255,255,.75)');g.addColorStop(1,'rgba(255,255,255,0)');x.fillStyle=g;x.fillRect(0,0,128,8)});
  IMG.noise=mk(64,64,(x)=>{for(let i=0;i<64;i++)for(let j=0;j<64;j+=1){x.fillStyle=`hsl(${Math.random()*360},85%,${35+Math.random()*30}%)`;x.fillRect(i,j,1,1)}});
  IMG.conf=mk(16,10,(x)=>{const g=x.createLinearGradient(0,0,0,10);g.addColorStop(0,'#fff');g.addColorStop(1,'#d8d8d8');x.fillStyle=g;x.fillRect(0,0,16,10)});
  IMG.card=mk(40,30,(x)=>{const g=x.createLinearGradient(0,0,40,30);g.addColorStop(0,'#ffe9a8');g.addColorStop(.5,'#f6c344');g.addColorStop(1,'#d9962a');x.fillStyle=g;x.fillRect(0,0,40,30);x.strokeStyle='rgba(255,255,255,.85)';x.lineWidth=3;x.strokeRect(1.5,1.5,37,27);x.fillStyle='rgba(255,255,255,.7)';x.beginPath();x.moveTo(20,7);x.lineTo(23,15);x.lineTo(20,23);x.lineTo(17,15);x.fill()});
  IMG.edge=mk(256,192,(x)=>{x.shadowColor='#fff';x.shadowBlur=14;x.strokeStyle='rgba(255,255,255,.95)';x.lineWidth=5;x.strokeRect(14,14,228,164);x.shadowBlur=0;x.lineWidth=2;x.strokeRect(14,14,228,164)});
  IMG.streak=mk(128,4,(x)=>{const g=x.createLinearGradient(0,0,128,0);g.addColorStop(0,'rgba(255,255,255,0)');g.addColorStop(.85,'rgba(255,255,255,.9)');g.addColorStop(1,'rgba(255,255,255,0)');x.fillStyle=g;x.fillRect(0,0,128,4)});
  IMG.ink=mk(96,96,(x)=>{x.fillStyle='rgba(30,22,40,.92)';for(let i=0;i<14;i++){x.beginPath();x.arc(48+(Math.random()-.5)*44,48+(Math.random()-.5)*44,8+Math.random()*18,0,7);x.fill()}});
}
// 按游戏分组按需下载：打开哪个游戏才下它的图（拼图只下这一局抽中的那张），不再一次下全部
const COMMON_ASSETS=['prop-sparkle'];
// v2 的古迹奔跑、赛车、打魔王全是程序化 3D / 矢量画面，不下载图片；v1 贴图版按游戏下它自己的图
const GAME_ASSETS={climb:[],race:[],boss:[]};
const GAME_ASSETS1={
  climb:['prop-dust','bg-mountain','hiker-stand','hiker-walk1','hiker-walk2','hiker-slip','hiker-climb','hiker-cheer','prop-tent','prop-tent-lit','prop-flag','prop-star','prop-star-gray'],
  race:['kart-smoke','bg-track','kart-kart','kart-flame','kart-finish','kart-checkpoint'],
  boss:['prop-dust','kart-smoke','bg-castle','knight-idle','knight-slash','knight-power','knight-hurt','slime-calm','slime-angry','slime-rage','slime-down']
};
const loadingImg={};
// 下图：失败或 20 秒没下完就换个地址再试一次；还不行就用程序画的替身图（拼图画一幅抽象插画），
// 保证「素材加载中」一定会结束、画面一定有东西，不会一直黑着
function loadImg(n){
  if(IMG[n])return Promise.resolve();
  if(!loadingImg[n])loadingImg[n]=new Promise(res=>{
    let tries=0,done=false,timer=0;
    const ok=im=>{if(done)return;done=true;clearTimeout(timer);IMG[n]=im;res()};
    const go=()=>{const im=new Image();clearTimeout(timer);timer=setTimeout(fail,20000);im.onload=()=>{if(im.naturalWidth)ok(im);else fail()};im.onerror=fail;im.src=assetBase+'assets/'+n+'.webp'+(tries?'?r='+Date.now():'')};
    function fail(){if(done)return;if(++tries<2){setTimeout(go,800);return}console.warn('[打字游戏] 素材下载失败，改用替身图：'+n);ok(standIn(n))}
    go()});
  return loadingImg[n];
}
// 替身图：和原图一样有 naturalWidth / naturalHeight，下游代码不用区分
function standIn(n){
  const pic=n.indexOf('pic-')===0,w=pic?800:64,h=pic?600:64;
  const c=mk(w,h,(x)=>{
    if(!pic){const g=x.createRadialGradient(32,32,0,32,32,30);g.addColorStop(0,'rgba(255,255,255,1)');g.addColorStop(1,'rgba(255,255,255,0)');x.fillStyle=g;x.fillRect(0,0,64,64);return}
    const hue={'pic-forest':120,'pic-sea':200,'pic-space':260}[n]||30;
    const g=x.createLinearGradient(0,0,0,h);g.addColorStop(0,`hsl(${hue+20},70%,72%)`);g.addColorStop(1,`hsl(${hue-20},60%,38%)`);x.fillStyle=g;x.fillRect(0,0,w,h);
    for(let i=0;i<46;i++){x.fillStyle=`hsla(${hue+(Math.random()-.5)*120},75%,${45+Math.random()*35}%,.55)`;x.beginPath();x.arc(Math.random()*w,Math.random()*h,20+Math.random()*90,0,7);x.fill()}
    x.fillStyle='rgba(255,255,255,.85)';x.font='bold 54px "Microsoft YaHei",sans-serif';x.textAlign='center';x.fillText(PICS[n.slice(4)]||'打字拼图',w/2,h/2+18)});
  c.naturalWidth=w;c.naturalHeight=h;return c;
}
function loadSet(list){return Promise.all(list.map(loadImg))}
function assetsFor(g,picKey){return g==='pixel'?['pic-'+picKey]:((ver==='v1'?GAME_ASSETS1:GAME_ASSETS)[g]||[])}
function loadAssets(){
  genTextures();
  return loadSet(COMMON_ASSETS);
}

/* ================= 渲染器：three.js（特效）与 Canvas 2D（普通），同一套画图接口 ================= */
let W=1,H=1,SB=12;
/* 镜头：跟随、推拉、冲击放大、震动都走这里，不再用 CSS 抖画布 */
const CAM={z:1,tz:1,punch:0,fx:0,fy:0,tfx:0,tfy:0,sx:0,sy:0};
function camReset(){Object.assign(CAM,{z:1,tz:1,punch:0,fx:W/2,fy:H/2,tfx:W/2,tfy:H/2,sx:0,sy:0})}
function camUpdate(dt){CAM.punch*=Math.pow(.004,dt);CAM.z+=(CAM.tz-CAM.z)*Math.min(1,dt*3);CAM.fx+=(CAM.tfx-CAM.fx)*Math.min(1,dt*6);CAM.fy+=(CAM.tfy-CAM.fy)*Math.min(1,dt*6);
  const k=FX.shake;CAM.sx=k?(Math.random()-.5)*k:0;CAM.sy=k?(Math.random()-.5)*k:0}
// 铺满画面的游戏（拼图）：画面边缘不能露黑，所以震屏时同时略微放大，保证看到的范围始终在画面里
function camView(){let z=Math.max(1,CAM.z*(1+CAM.punch));const cx=clamp(CAM.fx,0,W),cy=clamp(CAM.fy,0,H);
  if(game().fill){const a=Math.abs(CAM.sx),b=Math.abs(CAM.sy);z=Math.max(z,1+Math.max(a/Math.max(cx,1),a/Math.max(W-cx,1),b/Math.max(cy,1),b/Math.max(H-cy,1)))}
  return{z,cx,cy,sx:CAM.sx,sy:CAM.sy}}
let TIME=0;
function freshSt(){return{ripples:[],desat:0,tint:[0,0,0,0],edge:0,rb:[0,.5,.5],ca:0,bloom:.55,vd:.35}}

function GLRenderer(canvas){
  const T=THREE;
  const renderer=new T.WebGLRenderer({canvas,antialias:true,powerPreference:'low-power',failIfMajorPerformanceCaveat:false});
  // 这块画布的 WebGL 已经丢了（显卡重置、同一页面开了太多 3D 画布被浏览器收回）：不用它，退回普通版
  const glx=renderer.getContext();if(glx.isContextLost&&glx.isContextLost()){renderer.dispose();throw new Error('webgl lost')}
  const onLost=e=>{e.preventDefault();setTimeout(()=>onGLLost(),0)};canvas.addEventListener('webglcontextlost',onLost,false);
  let probeAt=null,probeRes=null;
  const pr=Math.min(PR_CAP,devicePixelRatio||1);renderer.setPixelRatio(pr);renderer.setClearColor(0x000000,1);
  const scene=new T.Scene(),cam=new T.OrthographicCamera(0,1,0,1,-10,10);
  const geo=new T.PlaneGeometry(1,1,4,10),texCache=new Map(),pool=[];let used=0;
  /* 顶点着色器：lean = 以脚底为轴的倾斜；wob = 果冻 / 风吹形变（越往上越明显） */
  const VS=`uniform vec4 uvRect;uniform vec4 def;varying vec2 vUv;
    void main(){vUv=uvRect.xy+uv*uvRect.zw;vec3 p=position;float h=p.y+0.5;
      p.x+=def.x*h;
      if(def.y>0.0){p.x+=sin(def.w*6.0+def.z+p.y*4.0)*def.y*0.10*h;p.y+=sin(def.w*8.0+def.z+p.x*5.0)*def.y*0.035*h;}
      gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.0);}`;
  const FS='uniform sampler2D map;uniform vec3 tint;uniform float opacity;uniform float flash;varying vec2 vUv;void main(){vec4 c=texture2D(map,vUv);vec3 col=mix(c.rgb*tint,vec3(1.0),flash);gl_FragColor=vec4(col,c.a*opacity);}';
  function tex(src){let t=texCache.get(src);if(!t){t=src.tagName==='CANVAS'?new T.CanvasTexture(src):new T.Texture(src);t.minFilter=T.LinearFilter;t.generateMipmaps=false;t.wrapS=t.wrapT=T.ClampToEdgeWrapping;t.needsUpdate=true;texCache.set(src,t)}return t}
  function mesh(){let m=pool[used];if(!m){m=new T.Mesh(geo,new T.ShaderMaterial({uniforms:{map:{value:null},uvRect:{value:new T.Vector4(0,0,1,1)},def:{value:new T.Vector4(0,0,0,0)},tint:{value:new T.Color(1,1,1)},opacity:{value:1},flash:{value:0}},vertexShader:VS,fragmentShader:FS,transparent:true,depthTest:false,depthWrite:false,side:T.DoubleSide}));pool.push(m);scene.add(m)}used++;m.visible=true;m.renderOrder=used;return m}
  // 后期：波纹扭曲、径向模糊（冲刺）、色差（暴击）、泛光、去色、色调、暗角、玻璃折射
  const rt=new T.WebGLRenderTarget(4,4,{minFilter:T.LinearFilter,magFilter:T.LinearFilter});
  const rips=[];for(let i=0;i<8;i++)rips.push(new T.Vector4(0,0,0,0));
  const glassR=[],glassRad=[];for(let i=0;i<8;i++){glassR.push(new T.Vector4(0,0,0,0));glassRad.push(0)}
  const post=new T.ShaderMaterial({uniforms:{gr:{value:glassR},grr:{value:glassRad},tDiffuse:{value:rt.texture},res:{value:new T.Vector2(1,1)},rip:{value:rips},desat:{value:0},tintC:{value:new T.Vector4(0,0,0,0)},vign:{value:new T.Vector4(0,0,0,0)},
      rb:{value:new T.Vector3(0,.5,.5)},ca:{value:0},bloom:{value:0},vd:{value:0}},
    vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
    fragmentShader:`uniform vec4 gr[8];uniform float grr[8];float sdRR(vec2 p,vec2 c,vec2 hs,float r){vec2 q=abs(p-c)-hs+r;return length(max(q,0.0))+min(max(q.x,q.y),0.0)-r;}
    uniform sampler2D tDiffuse;uniform vec2 res;uniform vec4 rip[8];uniform float desat;uniform vec4 tintC;uniform vec4 vign;uniform vec3 rb;uniform float ca;uniform float bloom;uniform float vd;varying vec2 vUv;
    void main(){vec2 uv=vUv;vec2 p=vUv*res;float glow=0.0;
      for(int i=0;i<8;i++){vec4 r=rip[i];if(r.w<=0.0)continue;vec2 d=p-r.xy;float dist=length(d)+0.001;float w=dist-r.z;float k=exp(-w*w/900.0)*r.w;uv-=d/dist*k*10.0/res;glow+=k*0.12;}
      float ge=-1.0;vec2 go=vec2(0.0);
      for(int i=0;i<8;i++){vec4 b=gr[i];if(b.z<=0.0)continue;vec2 bc=b.xy+b.zw*0.5;vec2 hs=b.zw*0.5;float rr=grr[i];float d=sdRR(p,bc,hs,rr);
        if(d<0.0){float e=1.0-clamp(-d/18.0,0.0,1.0);vec2 n=vec2(sdRR(p+vec2(1.0,0.0),bc,hs,rr)-sdRR(p-vec2(1.0,0.0),bc,hs,rr),sdRR(p+vec2(0.0,1.0),bc,hs,rr)-sdRR(p-vec2(0.0,1.0),bc,hs,rr));
          n=n/(length(n)+1e-4);go=-n*e*e*22.0;ge=e;}}
      vec4 c;
      if(ge>=0.0){vec2 tuv=uv+go/res;vec3 acc=vec3(0.0);
        for(int k=0;k<14;k++){float a=float(k)*2.39996;float rr=2.0+float(k)*0.75;acc+=texture2D(tDiffuse,tuv+vec2(cos(a),sin(a))*rr/res).rgb;}
        acc/=14.0;acc.r=mix(acc.r,texture2D(tDiffuse,tuv+go*0.18/res).r,ge*0.7);acc.b=mix(acc.b,texture2D(tDiffuse,tuv-go*0.18/res).b,ge*0.7);
        float l=dot(acc,vec3(.299,.587,.114));acc=mix(vec3(l),acc,1.35);c=vec4(acc*0.58+0.02+ge*ge*0.20,1.0);}
      else{
        if(rb.x>0.0){vec3 acc=vec3(0.0);vec2 dir=rb.yz-uv;float m=smoothstep(0.08,0.5,length(dir));for(int k=0;k<8;k++){acc+=texture2D(tDiffuse,uv+dir*rb.x*m*float(k)/8.0).rgb;}c=vec4(acc/8.0,1.0);}
        else c=texture2D(tDiffuse,uv);
        if(ca>0.0){vec2 d=(uv-0.5)*ca*0.025;c.r=texture2D(tDiffuse,uv+d).r;c.b=texture2D(tDiffuse,uv-d).b;}
        if(bloom>0.0){vec3 b=vec3(0.0);for(int k=0;k<8;k++){float a=float(k)*0.7854;vec3 s=texture2D(tDiffuse,uv+vec2(cos(a),sin(a))*6.0/res).rgb;b+=max(s-0.68,0.0);}c.rgb+=b/8.0*bloom*1.8;}
      }
      float g=dot(c.rgb,vec3(.299,.587,.114));c.rgb=mix(c.rgb,vec3(g),desat);
      c.rgb=mix(c.rgb,tintC.rgb,tintC.a);c.rgb+=glow;float v=length(vUv-0.5);c.rgb*=1.0-smoothstep(.42,.95,v)*vd;c.rgb=mix(c.rgb,vign.rgb,smoothstep(.3,.75,v)*vign.a);gl_FragColor=vec4(c.rgb,1.0);}`});
  const postScene=new T.Scene(),postCam=new T.Camera();postScene.add(new T.Mesh(new T.PlaneGeometry(2,2),post));
  const st=freshSt();
  return {kind:'gl',st,
    resize(w,h){renderer.setSize(w,h,false);rt.setSize(Math.round(w*pr),Math.round(h*pr));post.uniforms.res.value.set(w,h)},
    begin(v){used=0;const z=v.z;cam.left=(0-v.cx-v.sx)/z+v.cx;cam.right=(W-v.cx-v.sx)/z+v.cx;cam.top=(0-v.cy-v.sy)/z+v.cy;cam.bottom=(H-v.cy-v.sy)/z+v.cy;cam.updateProjectionMatrix()},
    img(src,x,y,w,h,o={}){if(!src)return;const m=mesh(),u=m.material.uniforms,iw=src.naturalWidth||src.width,ih=src.naturalHeight||src.height;
      u.map.value=tex(src);if(o.dirty){u.map.value.needsUpdate=true}
      const sx=o.sx||0,sy=o.sy||0,sw=o.sw||iw,sh=o.sh||ih;u.uvRect.value.set(sx/iw,1-(sy+sh)/ih,sw/iw,sh/ih);
      u.def.value.set((o.lean||0)*(o.flip?-1:1),o.wob||0,o.ph||0,TIME);
      const c=o.color;if(c)u.tint.value.setRGB(c[0],c[1],c[2]);else u.tint.value.setRGB(1,1,1);
      u.opacity.value=o.alpha==null?1:o.alpha;u.flash.value=o.flash||0;
      m.material.blending=o.add?T.AdditiveBlending:T.NormalBlending;
      m.position.set(x+w/2,y+h/2,0);m.scale.set(o.flip?-w:w,-h,1);m.rotation.z=-(o.rot||0)},
    rect(x,y,w,h,c,a=1,add){this.img(IMG.white,x,y,w,h,{color:c,alpha:a,add})},
    dirty(src){const t=texCache.get(src);if(t)t.needsUpdate=true},
    end(){for(let i=used;i<pool.length;i++)pool[i].visible=false;
      const now=performance.now()/1000;st.ripples=st.ripples.filter(r=>now-r.t0<r.dur);
      for(let i=0;i<8;i++){const r=st.ripples[i];if(r){const k=(now-r.t0)/r.dur;rips[i].set(r.x,H-r.y,r.max*k,r.amp*(1-k))}else rips[i].set(0,0,0,0)}
      st.edge=Math.max(0,st.edge-0.04);
      {const host=$('gwrap'),hr=host.getBoundingClientRect();let n=0;
       for(const el of ($('gframe').dataset.skin==='glass'?host.querySelectorAll('.pnl'):[])){if(n>=8)break;if(!el.getClientRects().length)continue;const b=el.getBoundingClientRect();if(b.width<2)continue;
         if(el._r==null)el._r=parseFloat(getComputedStyle(el).borderTopLeftRadius)||0;const x=b.left-hr.left,y=b.top-hr.top;
         glassR[n].set(x,H-y-b.height,b.width,b.height);glassRad[n]=Math.min(el._r,b.width/2,b.height/2);n++}
       for(let i=n;i<8;i++)glassR[i].set(0,0,0,0)}
      const U=post.uniforms;U.desat.value=st.desat;U.tintC.value.set(...st.tint);U.vign.value.set(.9,.15,.15,st.edge*.7);
      U.rb.value.set(st.rb[0],st.rb[1],1-st.rb[2]);U.ca.value=st.ca;U.bloom.value=st.bloom;U.vd.value=st.vd;
      renderer.setRenderTarget(rt);renderer.render(scene,cam);renderer.setRenderTarget(null);renderer.render(postScene,postCam);
      // 自检：这一帧刚画完，按要求读回 1 个像素（画面坐标），看显卡是不是真的把画画出来了
      if(probeAt){try{const b=new Uint8Array(4);glx.readPixels(Math.round(probeAt[0]*pr),Math.round((H-probeAt[1])*pr),1,1,glx.RGBA,glx.UNSIGNED_BYTE,b);probeRes=[b[0]/255,b[1]/255,b[2]/255]}catch(e){probeRes=null}probeAt=null}},
    probe(x,y){probeAt=[x,y];probeRes=null},probeResult(){const r=probeRes;probeRes=null;return r},
    ripple(x,y,amp=1,max=200,dur=.7){st.ripples.push({x,y,amp,max,dur,t0:performance.now()/1000});if(st.ripples.length>8)st.ripples.shift()},
    flashEdge(){st.edge=1},clearFx(){Object.assign(st,freshSt())},
    dispose(){canvas.removeEventListener('webglcontextlost',onLost);renderer.dispose()}};
}
function C2DRenderer(canvas){
  const ctx=canvas.getContext('2d');let pr=1;const st=freshSt();
  const css=c=>`rgb(${c[0]*255|0},${c[1]*255|0},${c[2]*255|0})`;
  return {kind:'2d',st,
    resize(w,h){pr=Math.min(PR_CAP,devicePixelRatio||1);canvas.width=w*pr;canvas.height=h*pr},
    begin(v){ctx.setTransform(pr,0,0,pr,0,0);ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';ctx.fillStyle='#000';ctx.fillRect(0,0,W,H);
      const z=v.z;ctx.setTransform(pr*z,0,0,pr*z,pr*(v.cx*(1-z)+v.sx),pr*(v.cy*(1-z)+v.sy))},
    img(src,x,y,w,h,o={}){if(!src)return;ctx.save();ctx.globalAlpha=o.alpha==null?1:o.alpha;if(o.add)ctx.globalCompositeOperation='lighter';
      ctx.translate(x+w/2,y+h/2);if(o.rot)ctx.rotate(o.rot);if(o.flip)ctx.scale(-1,1);
      let lean=o.lean||0;if(o.wob)lean+=Math.sin(TIME*6+(o.ph||0))*o.wob*.1;
      if(lean){ctx.translate(0,h/2);ctx.transform(1,0,-lean*w/h*(o.flip?-1:1),1,0,0);ctx.translate(0,-h/2)}
      if(src===IMG.dot&&o.color){const g=ctx.createRadialGradient(0,0,0,0,0,Math.max(w,h)/2);g.addColorStop(0,css(o.color));g.addColorStop(1,'rgba(0,0,0,0)');ctx.fillStyle=g;ctx.scale(1,h/w);ctx.beginPath();ctx.arc(0,0,w/2,0,7);ctx.fill()}
      else if(src===IMG.white){ctx.fillStyle=o.color?css(o.color):'#fff';ctx.fillRect(-w/2,-h/2,w,h)}
      else{const iw=src.naturalWidth||src.width,ih=src.naturalHeight||src.height;ctx.drawImage(src,o.sx||0,o.sy||0,o.sw||iw,o.sh||ih,-w/2,-h/2,w,h);
        if(o.flash){ctx.globalCompositeOperation='lighter';ctx.globalAlpha*=o.flash;ctx.drawImage(src,o.sx||0,o.sy||0,o.sw||iw,o.sh||ih,-w/2,-h/2,w,h)}}
      ctx.restore()},
    rect(x,y,w,h,c,a=1,add){this.img(IMG.white,x,y,w,h,{color:c,alpha:a,add})},
    dirty(){},
    end(){const now=performance.now()/1000;st.ripples=st.ripples.filter(r=>now-r.t0<r.dur);
      ctx.save();ctx.setTransform(pr,0,0,pr,0,0);
      for(const r of st.ripples){const k=(now-r.t0)/r.dur;ctx.globalAlpha=Math.min(1,r.amp)*(1-k)*.8;ctx.strokeStyle='#fff';ctx.lineWidth=4*(1-k)+1;ctx.beginPath();ctx.arc(r.x,r.y,r.max*k,0,7);ctx.stroke()}
      if(st.desat>0){ctx.globalAlpha=st.desat;ctx.globalCompositeOperation='saturation';ctx.fillStyle='#808080';ctx.fillRect(0,0,W,H);ctx.globalCompositeOperation='source-over'}
      if(st.tint[3]>0){ctx.globalAlpha=st.tint[3];ctx.fillStyle=css(st.tint);ctx.fillRect(0,0,W,H)}
      ctx.globalAlpha=1;{const g=ctx.createRadialGradient(W/2,H/2,Math.min(W,H)*.35,W/2,H/2,Math.hypot(W,H)*.6);g.addColorStop(0,'rgba(0,0,0,0)');g.addColorStop(1,`rgba(0,0,0,${st.vd*.8})`);ctx.fillStyle=g;ctx.fillRect(0,0,W,H)}
      st.edge=Math.max(0,st.edge-0.04);if(st.edge>0){const g=ctx.createRadialGradient(W/2,H/2,Math.min(W,H)*.3,W/2,H/2,Math.max(W,H)*.75);g.addColorStop(0,'rgba(230,40,40,0)');g.addColorStop(1,`rgba(230,40,40,${st.edge*.6})`);ctx.fillStyle=g;ctx.fillRect(0,0,W,H)}
      ctx.restore()},
    ripple(x,y,amp=1,max=200,dur=.7){st.ripples.push({x,y,amp,max,dur,t0:performance.now()/1000});if(st.ripples.length>8)st.ripples.shift()},
    flashEdge(){st.edge=1},clearFx(){Object.assign(st,freshSt())},dispose(){}};
}
let R=C2DRenderer($('cv2d'));
let quality=opts.quality||'auto',autoChecked=false,frameLog=[];
const SKIN_IDS=['fun','pixel','sticker','hud'];
let skin=SKIN_IDS.includes(opts.skin)?opts.skin:'fun';
function applySkin(k){if(!SKIN_IDS.includes(k))k='fun';skin=k;$('gframe').dataset.skin=k;root.querySelectorAll('.pnl').forEach(e=>e._r=null);requestAnimationFrame(resize)}

// 浏览器能不能建 WebGL（不依赖 three.js 有没有下完，结果缓存）；canGL = 能建而且 three.js 到了
let glAvail=null;
function hasGLCtx(){if(glAvail===null)glAvail=v3dHasWebGL();return glAvail}
function canGL(){return !!THREE&&hasGLCtx()}
function pickRenderer(){if(glBroken&&quality!=='2d')return ['2d',glBroken];return [quality==='2d'?'2d':(quality==='gl'||canGL())?'gl':'2d',quality==='auto'&&!hasGLCtx()?'浏览器不支持':'']}
function useRenderer(kind,why,silent){
  try{R.dispose?.()}catch{}
  const glc=$('cvgl'),c2=$('cv2d');
  if(kind==='gl'){try{R=GLRenderer(glc);glc.hidden=false;c2.hidden=true}catch(e){kind='2d';why='这台电脑开不了特效'}}
  if(kind!=='gl'){R=C2DRenderer(c2);c2.hidden=false;glc.hidden=true}
  if(!silent)opts.onQuality?.(kind,why||'');$('gframe').classList.toggle('gl',kind==='gl');
  resize();frameLog=[];
}
// 特效版（WebGL）画布的上下文丢了：马上换普通版接着画，这一页之后都不再用这块画布的 WebGL
let glBroken='';
function onGLLost(){glBroken='显卡忙，已换普通版';if(R.kind==='gl'&&!game().is3d)useRenderer('2d',glBroken)}
// 拼图特效版自检：揭开几格以后读回格子中心的像素，原图这里明明有颜色、屏幕上却是全黑，说明这台电脑的显卡没把画画出来
// （驱动问题、贴图上传失败等），连续两次就自动换成普通版。只检查一轮，不影响拼图本身的逻辑。
const glCheck={done:false,fail:0,t:0,i:-1};
function glSelfCheck(dt){
  if(glCheck.done||R.kind!=='gl'||game()!==pixel||!pixel.pic||pixel.shown<8)return;
  const C_=pixel.COLS,lum=c=>c[0]*.3+c[1]*.59+c[2]*.11;
  if(glCheck.i>=0){const got=R.probeResult(),i=glCheck.i;glCheck.i=-1;
    if(!got){glCheck.done=true;return}
    // 原图在这一片（3×3 格）的平均亮度
    let want=0;for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)want+=lum(pixel.tileColor(i+dy*C_+dx))/9;
    if(want>.15&&lum(got)<.03){if(++glCheck.fail>=2){glCheck.done=true;useRenderer('2d','这台电脑的特效版显示不出拼图，已换普通版')}}
    else glCheck.done=true;
    return}
  glCheck.t-=dt;if(glCheck.t>0)return;glCheck.t=.4;
  // 挑一格：它和周围 8 格都已经落好、没有错块、不在画面边上（镜头轻微缩放平移也还落在揭开的区域里）
  const ok=j=>pixel.done[j]&&!pixel.defects.has(j);
  for(let k=0;k<pixel.shown;k++){const i=pixel.order[k],c=i%C_,r=i/C_|0;
    if(c<2||r<2||c>C_-3||r>pixel.ROWS-3)continue;
    let all=true;for(let dy=-1;dy<=1&&all;dy++)for(let dx=-1;dx<=1;dx++)if(!ok(i+dy*C_+dx)){all=false;break}
    if(!all||pixel.fly.some(f=>Math.abs((f.i%C_)-c)<=1&&Math.abs((f.i/C_|0)-r)<=1))continue;
    const[x,y]=pixel.tileXY(i);glCheck.i=i;R.probe(x,y);return}
}
// 拼图揭开前（还没开始、一格都没揭）在黑色遮罩上给一句提示，免得以为画面坏了
function syncHint(){const h=$('hint');if(!h)return;const on=!game().is3d&&game()===pixel&&assetsReady&&!S.running&&!settled&&pixel.shown===0;if(h.hidden===on)h.hidden=!on}

// 选中的是 3D 游戏：精灵渲染器换成不占 WebGL 的 2D 版并藏起来，画面交给 V3D；换回拼图时按画质恢复
function syncRenderer(){
  const g=game();
  if(g.is3d){if(R.kind==='gl')useRenderer('2d','',true);$('cvgl').hidden=true;$('cv2d').hidden=true;V3D.activate(g.kind);V3D.resize(W,H)}
  else if(V3D.active){V3D.deactivate();useRenderer(...pickRenderer())}
}
function setQuality(q){quality=q||'auto';autoChecked=false;V3D.setQuality(quality);if(game().is3d)return;useRenderer(...pickRenderer())}
function resize(){const fr=root.querySelector('.gstage');if(fr)fr.classList.toggle('narrow',fr.clientWidth<=560);const r=$('gwrap').getBoundingClientRect();W=Math.max(1,r.width);H=Math.max(1,r.height);SB=12;R.resize(W,H);V3D.resize(W,H);game().resize?.()}

/* ================= 粒子：火花拖尾、彩带、闪光、烟雾、速度线 ================= */
const PAL=[[1,.82,.3],[1,.45,.62],[.45,.8,1],[.5,1,.6],[.8,.55,1],[1,.6,.3]];
const FX={parts:[],shake:0,stop:0,
  reset(){this.parts=[];this.shake=0;this.stop=0;camReset()},
  add(p){this.parts.push(p);if(this.parts.length>PART_CAP)this.parts.splice(0,this.parts.length-PART_CAP)},
  burst(x,y,color,n=10,sp=140,size=10,life=.7){for(let i=0;i<n;i++){const a=Math.random()*Math.PI*2,v=sp*(.35+Math.random());this.add({k:'spark',x,y,vx:Math.cos(a)*v,vy:Math.sin(a)*v-sp*.3,color,t:0,life:life*(.6+Math.random()*.6),s:size*(.45+Math.random()*.7),g:260})}},
  confetti(x,y,n=30,sp=280,spread=Math.PI*.9){for(let i=0;i<n;i++){const a=-Math.PI/2+(Math.random()-.5)*spread,v=sp*(.5+Math.random()*.7);this.add({k:'conf',x,y,vx:Math.cos(a)*v,vy:Math.sin(a)*v,color:PAL[Math.random()*PAL.length|0],t:0,life:1.8+Math.random()*1.2,s:7+Math.random()*6,rot:Math.random()*6,vr:(Math.random()-.5)*14,fl:Math.random()*6,g:380})}},
  sparkle(x,y,s=24,life=.6,color){this.add({k:'twk',x,y,vx:0,vy:-10,t:0,life,s,rot:Math.random()*3,color,g:0})},
  smoke(x,y,s,vx,vy,life,img='kart-smoke',color,alpha=.75){this.add({k:'smk',x,y,vx,vy,t:0,life,s,img,color,a:alpha,rot:(Math.random()-.5)*.6,g:0,flip:Math.random()<.5})},
  line(x,y,len,vx,life,alpha=.4,color){this.add({k:'line',x,y,vx,vy:0,len,t:0,life,a:alpha,color,g:0})},
  ember(x,y,color){this.add({k:'spark',x,y,vx:(Math.random()-.5)*20,vy:-30-Math.random()*40,color,t:0,life:1+Math.random(),s:2+Math.random()*2.5,g:-10})},
  hitstop(t){this.stop=Math.max(this.stop,t)},
  punch(z,x,y){CAM.punch=Math.max(CAM.punch,z);if(x!=null){CAM.tfx=x;CAM.tfy=y}},
  update(dt){this.shake=Math.max(0,this.shake-dt*28);
    for(const p of this.parts){p.t+=dt;p.x+=p.vx*dt;p.y+=p.vy*dt;p.vy+=(p.g||0)*dt;
      if(p.k==='conf'){p.vx*=Math.pow(.35,dt);p.vy=Math.min(p.vy,90+Math.sin(p.t*6+p.fl)*30);p.rot+=p.vr*dt;p.x+=Math.sin(p.t*5+p.fl)*30*dt}
      else if(p.k==='spark')p.vx*=Math.pow(.25,dt)}
    this.parts=this.parts.filter(p=>p.t<p.life)},
  draw(){for(const p of this.parts){const k=1-p.t/p.life;
    if(p.k==='spark'){const v=Math.hypot(p.vx,p.vy),L=p.s*2+v*.05;R.img(IMG.dot,p.x-L/2,p.y-p.s*.7,L,p.s*1.4,{color:p.color,alpha:Math.min(1,k*1.4),add:true,rot:Math.atan2(p.vy,p.vx)})}
    else if(p.k==='conf'){const sw=Math.abs(Math.cos(p.t*9+p.fl));R.img(IMG.conf,p.x-p.s/2,p.y-p.s*.3,p.s,p.s*.6*(.25+.75*sw),{color:p.color.map(c=>c*(.7+.3*sw)),alpha:Math.min(1,k*3),rot:p.rot})}
    else if(p.k==='twk'){const e=Math.sin(Math.min(1,p.t/p.life)*Math.PI),s=p.s*e;R.img(IMG['prop-sparkle'],p.x-s/2,p.y-s/2,s,s,{add:true,alpha:e,rot:p.rot+p.t*2,color:p.color})}
    else if(p.k==='smk'){const im=IMG[p.img];if(!im)continue;const g=1+(1-k)*1.6,s=p.s*g,w=s*im.naturalWidth/im.naturalHeight;R.img(im,p.x-w/2,p.y-s/2,w,s,{alpha:k*p.a,color:p.color,rot:p.rot,flip:p.flip})}
    else if(p.k==='line'){R.img(IMG.streak,p.x,p.y-1,p.len,2.2,{alpha:p.a*Math.sin(k*Math.PI),add:true,color:p.color})}}}};
const C={gold:[1,.82,.3],white:[1,1,1],green:[.5,1,.65],red:[1,.4,.35],blue:[.5,.8,1],pink:[1,.45,.7],orange:[1,.6,.25],purple:[.75,.45,1],grey:[.6,.6,.6]};
const tierColor=t=>[C.white,C.gold,C.orange,C.pink][t];
const lerp=(a,b,t)=>a+(b-a)*t,clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),rnd=(a,b)=>a+Math.random()*(b-a);
function spring(o,target,dt,k=220,d=14){o.v+=(target-o.x)*k*dt;o.v*=Math.exp(-d*dt);o.x+=o.v*dt}
function cover(img,x,y,w,h,cx=.5,cy=.5,zoom=1){const iw=img.naturalWidth,ih=img.naturalHeight,s=Math.max(w/iw,h/ih)*zoom,dw=iw*s,dh=ih*s;return{s,ox:x+(w-dw)*cx,oy:y+(h-dh)*cy,dw,dh}}
/* 以脚底中心为锚点画角色：sq 挤压拉伸（正 = 压扁），lean 倾斜，wob 果冻 */
function spr(im,cx,by,h,o={}){if(!im)return 0;const sq=o.sq||0,hh=h*(1-sq),w=h*im.naturalWidth/im.naturalHeight*(1+sq*.9);R.img(im,cx-w/2,by-hh,w,hh,o);return w}

/* ================= 游戏一：打字拼图 ================= */
const pixel={COLS:32,ROWS:24,fill:true,
  reset(){
    const c=curGameCfg();let key=this.forceKey||c.pic||'random';if(key==='random')key=['forest','sea','space'][Math.random()*3|0];
    this.picKey=key;this.lastKey=key;this.pic=IMG['pic-'+key];
    this.cv=this.cv||document.createElement('canvas');this.cv.width=800;this.cv.height=600;this.cx=this.cv.getContext('2d');this.cx.clearRect(0,0,800,600);
    const n=this.COLS*this.ROWS;this.done=new Uint8Array(n);this.order=this.bloomOrder();this.shown=0;this.fly=[];this.defects=new Map();this.acc=0;this.shine=-1;this.dirty=true;this.won=0;this.glintT=0;this.t=0;
  },
  bloomOrder(){const C_=this.COLS,R_=this.ROWS,n=C_*R_,seen=new Uint8Array(n),order=[],front=[];
    const add=i=>{seen[i]=1;order.push(i);const x=i%C_,y=i/C_|0;for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){const nx=x+dx,ny=y+dy;if(nx>=0&&ny>=0&&nx<C_&&ny<R_){const j=ny*C_+nx;if(!seen[j])front.push(j)}}};
    while(order.length<n){let i=-1;if(front.length&&Math.random()<.72){while(front.length){const k=Math.random()*front.length|0;const j=front[k];front[k]=front[front.length-1];front.pop();if(!seen[j]){i=j;break}}}
      if(i<0){do{i=Math.random()*n|0}while(seen[i])}add(i)}return order},
  // 不管原图多大、左右栏怎么拖，画都拉伸/压缩到整个游戏画面，四边贴齐，不留黑框也不出界
  box(){return{x:0,y:0,w:W,h:H,tw:W/this.COLS,th:H/this.ROWS}},
  // 光框贴着画面内沿画（IMG.edge 的线在贴图 14/256 处），外侧的光晕被画面边缘裁掉，不会跑到画面外
  edgeRect(b,m){const w=(b.w-2*m)*256/228,h=(b.h-2*m)*192/164;return[b.x+m-w*14/256,b.y+m-h*14/192,w,h]},
  place(i){const c=i%this.COLS,r=i/this.COLS|0,sw=this.pic.naturalWidth/this.COLS,sh=this.pic.naturalHeight/this.ROWS,dw=800/this.COLS,dh=600/this.ROWS;
    this.cx.drawImage(this.pic,c*sw,r*sh,sw,sh,c*dw,r*dh,dw+.5,dh+.5);this.done[i]=1;this.dirty=true},
  tileXY(i){const b=this.box();return[b.x+(i%this.COLS+.5)*b.tw,b.y+((i/this.COLS|0)+.5)*b.th]},
  onHit(c){
    if(c%20===0){const b=this.box();FX.punch(.025,b.x+b.w/2,b.y+b.h/2)}
  },
  /* 字和格子绑定：整幅画 768 格按「这篇文章的字数」平均分给每个字（按揭开顺序），
     第 pos 个字负责 tilesOf(pos) 这几格。文章多长都自动换算：字少一个字管好几格，字多（超过 768）就几个字合用一格。
     打错第 pos 个字，它那几格变花屏/墨渍；删掉重新打对，这几格恢复原画。 */
  tilesOf(pos){const n=this.order.length,L=Math.max(1,S.target.length),a=Math.min(n-1,Math.floor(pos*n/L)),b=Math.min(n,Math.max(a+1,Math.floor((pos+1)*n/L)));return this.order.slice(a,b)},
  badCount(){const ps=new Set();for(const d of this.defects.values())for(const p of d.pos)ps.add(p);return ps.size},
  onMiss(pos){if(pos==null)return;const s=stats(),low=s.rollAcc*100<s.base,ts=this.tilesOf(pos);
    for(const i of ts){const d=this.defects.get(i);if(d){d.pos.add(pos);if(low&&d.kind!=='ink'){d.kind='ink';d.t=0}}else this.defects.set(i,{kind:low?'ink':'glitch',seed:Math.random(),t:0,pos:new Set([pos])})}
    const[x,y]=this.tileXY(ts[0]);floatText(low?'墨渍扩散':'错块',x,y-8,'bad');FX.burst(x,y,C.grey,8,90,5);R.st.ca=.6},
  // 学生删掉错字、重新打对：这个字的格子恢复成原画（同一格还压着别的错字时，要那些字也改对才恢复）
  onFix(pos){let n=0;for(const i of this.tilesOf(pos)){const d=this.defects.get(i);if(!d||!d.pos.delete(pos)||d.pos.size)continue;this.defects.delete(i);n++;
      const[x,y]=this.tileXY(i);FX.burst(x,y,C.green,10,120,5);FX.sparkle(x,y,30,.6,C.green);if(n===1){R.ripple(x,y,.7,60,.45);floatText('修复',x,y-10,'good')}}
    if(n)this.dirty=true},
  onStage(i){this.shine=0;const b=this.box();R.ripple(b.x+b.w/2,b.y+b.h/2,1.6,Math.hypot(b.w,b.h)*.7,1);FX.punch(.05,b.x+b.w/2,b.y+b.h/2);FX.confetti(b.x+b.w/2,b.y+b.h*.2,26,320)},
  onEnd(win){if(win){for(const f of this.fly)this.place(f.i);for(let k=this.shown;k<this.order.length;k++)this.place(this.order[k]);this.shown=this.order.length;this.fly=[];this.shine=0;this.won=.001;const b=this.box();
      CAM.tz=1.06;CAM.tfx=b.x+b.w/2;CAM.tfy=b.y+b.h/2;
      for(let k=0;k<7;k++)setTimeout(()=>{FX.confetti(b.x+b.w*(.15+Math.random()*.7),b.y+b.h*.1,30,360);R.ripple(b.x+Math.random()*b.w,b.y+Math.random()*b.h,1,160,.8)},k*160)}},
  get winTitle(){return '画作完成！'},
  settleExtra(win){const d=this.badCount(),fr=!win?'':d===0?'<span class="frame gold">金色画框</span>':d<=3?'<span class="frame silver">银色画框</span>':'<span class="frame bronze">铜色画框</span>';
    return `<div class="sub2">「${PICS[this.picKey]}」${win?' · '+fr+' · 没改的错字 '+d+' 个':' · 拼到 '+Math.round(this.shown/this.order.length*100)+'%'}</div>`},
  update(dt,s){
    if(!this.pic)return;this.t+=dt;if(this.won)this.won+=dt;
    const n=this.order.length,want=Math.floor(s.prog*n),pend=want-this.shown;
    if(pend>0){const f=clamp(s.speed/s.target||1,.5,3);this.acc+=dt*(18*f+pend*2.2);let k=Math.min(pend,this.acc|0);this.acc-=k;
      const tier=tierOf(s.combo);
      while(k-->0){const i=this.order[this.shown++];
        if(this.fly.length>40){this.place(i);continue}
        this.fly.push({i,t:0,dur:.38+Math.random()*.14,tier,spin:(Math.random()-.5)*.8})}}
    for(const f of this.fly){f.t+=dt/f.dur;if(f.t>=1){this.place(f.i);const[x,y]=this.tileXY(f.i),col=this.tileColor(f.i);FX.burst(x,y,col,f.tier>=1?4:2,110,f.tier>=2?5:3.5,.45);if(f.tier>=1&&Math.random()<.3)R.ripple(x,y,.5+f.tier*.25,40+f.tier*20,.45);if(f.tier>=2&&Math.random()<.25)FX.sparkle(x,y,26,.5)}}
    this.fly=this.fly.filter(f=>f.t<1);
    for(const d of this.defects.values())d.t+=dt;
    // 已拼好的区域时不时闪一下
    this.glintT-=dt;if(this.glintT<=0&&this.shown>20){this.glintT=rnd(.15,.5)/(1+tierOf(s.combo));const i=this.order[Math.random()*this.shown|0];if(this.done[i]){const[x,y]=this.tileXY(i);FX.sparkle(x,y,rnd(14,30),rnd(.4,.8))}}
    R.st.desat=clamp((s.base-s.rollAcc*100)/40,0,.55)*(s.running?1:0);R.st.ca=Math.max(0,R.st.ca-dt*3);
    if(!this.won){CAM.tz=1+.012*Math.sin(this.t*.35);CAM.tfx=W/2+Math.sin(this.t*.22)*W*.04;CAM.tfy=H/2}
    R.st.vd=.12;
    if(this.shine>=0){this.shine+=dt*.9;if(this.shine>1.2)this.shine=-1}
    const bad=this.badCount();setBar('画质',1-Math.min(1,bad/12),bad?'#ffb347':'#6be38f',`${Math.round(this.shown/n*100)}% · 瑕疵 ${bad}`);
  },
  // 每格的平均颜色：把整幅图缩成 32×24 读一次（不再每揭一格就从大画布回读一次像素，那样在显卡加速的画布上很卡）
  tileColor(i){if(this._ck!==this.picKey||this._cp!==this.pic){this._ck=this.picKey;this._cp=this.pic;this._cd=null;
      try{const m=document.createElement('canvas');m.width=this.COLS;m.height=this.ROWS;const mx=m.getContext('2d',{willReadFrequently:true});mx.drawImage(this.pic,0,0,this.COLS,this.ROWS);this._cd=mx.getImageData(0,0,this.COLS,this.ROWS).data}catch(e){}}
    const d=this._cd;return d?[d[i*4]/255,d[i*4+1]/255,d[i*4+2]/255]:[.85,.85,.85]},
  draw(s){
    if(!this.pic)return;const b=this.box(),now=TIME;
    R.rect(-40,-40,W+80,H+80,[0,0,0]);
    R.img(this.cv,b.x,b.y,b.w,b.h,{dirty:this.dirty});this.dirty=false;if(R.dirty)R.dirty(this.cv);
    const sw=this.pic.naturalWidth/this.COLS,sh=this.pic.naturalHeight/this.ROWS;
    for(const f of this.fly){const e=1-Math.pow(1-Math.min(1,f.t),3),c=f.i%this.COLS,r=f.i/this.COLS|0,[tx,ty]=this.tileXY(f.i);
      // 翻牌落位：先是金色牌背，翻过来变成画面，同时从高处落下
      const ang=(1-e)*Math.PI,fx=Math.abs(Math.cos(ang)),sc=lerp(1.9,1,e),lift=(1-e)*b.th*2.2,w=b.tw*sc,h=b.th*sc;
      R.img(IMG.dot,tx-w*.7,ty-h*.2,w*1.4,h*.8,{color:[0,0,0],alpha:.35*(1-e)});
      if(f.tier>=1)R.img(IMG.dot,tx-w*1.5,ty-lift-h*1.5,w*3,h*3,{color:tierColor(f.tier),alpha:.5*(1-e),add:true});
      if(ang>Math.PI/2)R.img(IMG.card,tx-w*fx/2,ty-lift-h/2,w*fx,h,{rot:f.spin*(1-e)});
      else R.img(this.pic,tx-w*fx/2,ty-lift-h/2,w*fx,h,{sx:c*sw,sy:r*sh,sw,sh,rot:f.spin*(1-e),flash:(1-e)*.8})}
    for(const[i,d]of this.defects){const c=i%this.COLS,r=i/this.COLS|0,x=b.x+c*b.tw,y=b.y+r*b.th;
      if(d.kind==='glitch'){const o=(now*30+d.seed*64|0)%48,j=(Math.random()<.2)?(Math.random()-.5)*4:0;R.img(IMG.noise,x+j,y,b.tw+.5,b.th+.5,{sx:o,sy:(o*7)%48,sw:16,sh:12,alpha:.92})}
      else{const g=Math.min(1,d.t*3);R.img(IMG.ink,x-b.tw*.3,y-b.th*.3,b.tw*1.6*g,b.th*1.6*g,{alpha:.9*g,rot:d.seed*6,wob:.3,ph:d.seed*9})}}
    if(this.shine>=0){const x=b.x-b.w*.4+b.w*1.8*this.shine;R.img(IMG.shine,x-b.w*.2,b.y,b.w*.4,b.h,{alpha:.9,add:true,rot:.25})}
    if(s.combo>=10){const t=tierOf(s.combo),a=.35+Math.sin(now*8)*.2,col=tierColor(t),[ex,ey,ew,eh]=this.edgeRect(b,6);R.img(IMG.edge,ex,ey,ew,eh,{color:col,alpha:a,add:true})}
    if(this.won){const a=.75+Math.sin(now*3)*.2,d=this.badCount(),col=d===0?[1,.8,.3]:d<=3?[.85,.9,1]:[1,.6,.35];const[ex,ey,ew,eh]=this.edgeRect(b,8);R.img(IMG.edge,ex,ey,ew,eh,{color:col,alpha:a,add:true});
      const sx=b.x-b.w*.3+((now*.5)%1.6)*b.w;R.img(IMG.shine,sx,b.y,b.w*.25,b.h,{alpha:.5,add:true,rot:.25})}
  }};

/* ================= v1（2.31.0 贴图版）游戏二~四：登山闯关、极速赛道、勇者斗魔王 =================
   画面左下角 ‹ › 切到 v1 时用这三个（贴图在 public/typing-game/assets），v2 是下面的 3D 版。拼图两版共用。 */
/* ---------- v1 游戏二：登山闯关 ---------- */
const TRAIL=[[.11,.99],[.30,.91],[.46,.86],[.52,.81],[.45,.76],[.38,.73],[.47,.70],[.58,.67],[.60,.62],[.50,.58],[.47,.56],[.56,.54],[.62,.50],[.62,.45],[.57,.40],[.55,.36],[.60,.32],[.69,.29],[.70,.24],[.66,.21],[.69,.17],[.75,.13],[.76,.09]];
const climb1={
  reset(){this.disp=0;this.step=0;this.slip=0;this.cheer=0;this.jump=0;this.camX=null;this.camY=null;this.win=false;this.L=null;this.land={x:0,v:0};this.slipOff={x:0,v:0};this.lastStep=0;this.starPop=[0,0,0];this.t=0;this.flyT=0},
  bg(){return IMG['bg-mountain']},
  lens(){if(this.L)return this.L;const L=[0];for(let i=1;i<TRAIL.length;i++){const a=TRAIL[i-1],b=TRAIL[i];L.push(L[i-1]+Math.hypot((b[0]-a[0])*1.5,b[1]-a[1]))}return this.L=L},
  pt(p){const L=this.lens(),tot=L[L.length-1],want=clamp(p,0,1)*tot;for(let i=1;i<L.length;i++){if(want<=L[i]){const k=(want-L[i-1])/(L[i]-L[i-1]);return[lerp(TRAIL[i-1][0],TRAIL[i][0],k),lerp(TRAIL[i-1][1],TRAIL[i][1],k),TRAIL[i][0]<TRAIL[i-1][0]]}}const l=TRAIL[TRAIL.length-1];return[l[0],l[1],false]},
  view(){const bg=this.bg(),zoom=2.1,s=Math.max(W/bg.naturalWidth,H/bg.naturalHeight)*zoom;return{s,dw:bg.naturalWidth*s,dh:bg.naturalHeight*s}},
  toScreen(nx,ny){const v=this.view();return[nx*v.dw-this.camX,ny*v.dh-this.camY,v]},
  unit(){const v=this.view();return v.s*this.bg().naturalHeight/1280},
  onHit(c){if(c%10===0){const[x,y]=this.heroXY();FX.burst(x,y-40*this.unit(),C.gold,14,160,6);FX.sparkle(x,y-90*this.unit(),40,.6)}},
  onMiss(){this.slip=.5;this.slipOff.v-=.02;const[x,y]=this.heroXY();floatText('打滑！',x,y-70,'bad');const u=this.unit();for(let k=0;k<3;k++)FX.smoke(x+rnd(-20,20)*u,y-6*u,rnd(30,46)*u,rnd(-40,40),-rnd(10,30),.7,'prop-dust',null,.8)},
  onStage(i,st){this.cheer=1.3;this.jump=0.001;const[nx,ny]=this.pt(i/4),[x,y]=this.toScreen(nx,ny);FX.confetti(x,y-80,36,340);floatText('★'.repeat(st),x,y-110,'big');FX.punch(.08,x,y-60);this.starPop[i-1]=1},
  onEnd(win){if(win){this.win=true;this.cheer=99;this.jump=.001;const[x,y]=this.heroXY();CAM.tz=1.12;CAM.tfx=x;CAM.tfy=y-60;for(let k=0;k<8;k++)setTimeout(()=>{FX.confetti(x+(Math.random()-.5)*W*.6,y-160-Math.random()*60,30,320);R.ripple(x,y-100,1,200,.8)},k*180)}},
  winTitle:'登顶成功！',
  heroXY(){const[nx,ny]=this.pt(clamp(this.disp+this.slipOff.x,0,1));const[x,y]=this.toScreen(nx,ny);return[x,y]},
  update(dt,s){
    const bg=this.bg();if(!bg)return;this.t+=dt;
    const prev=this.disp;this.disp+=(s.prog-this.disp)*Math.min(1,dt*4);const vel=(this.disp-prev)/Math.max(dt,1e-3),moving=vel>5e-4;
    this.slip=Math.max(0,this.slip-dt);this.cheer=Math.max(0,this.cheer-dt);spring(this.slipOff,0,dt,60,9);spring(this.land,0,dt,260,12);
    if(this.jump){this.jump+=dt*1.8;if(this.jump>=1){this.jump=this.win?.001:0;this.land.v+=2.2}}
    const rate=2+clamp(s.speed/s.target,0,2.5)*3.2;if(moving&&s.running)this.step+=dt*rate;
    const u=this.unit();
    if(Math.floor(this.step)!==this.lastStep){this.lastStep=Math.floor(this.step);this.land.v+=.9;const[x,y]=this.heroXY();if(s.speed>=s.target*.8)FX.smoke(x+(this.lastStep%2?-10:8)*u,y-4*u,rnd(18,28)*u,-rnd(10,30),-rnd(5,15),.5,'prop-dust',null,.7)}
    const v=this.view(),[nx,ny]=this.pt(this.disp),tx=clamp(nx*v.dw-W*.5,0,v.dw-W),ty=clamp(ny*v.dh-H*.62,-H*.3,v.dh-H);
    if(this.camX==null){this.camX=tx;this.camY=ty}this.camX+=(tx-this.camX)*Math.min(1,dt*2.5);this.camY+=(ty-this.camY)*Math.min(1,dt*2.5);
    if(!this.win){CAM.tz=1+(s.running?.025+.015*Math.sin(this.t*.6):0);const[hx,hy]=this.heroXY();CAM.tfx=hx;CAM.tfy=hy-40}
    for(let i=0;i<3;i++)this.starPop[i]=Math.max(0,this.starPop[i]-dt*1.5);
    // 时间：白天 → 傍晚 → 夜晚，天黑了萤火虫出来
    const t=1-s.leftFrac;R.st.tint=t<.55?[0,0,0,0]:t<.8?[1,.55,.25,(t-.55)/.25*.22]:[.08,.08,.3,.22+(t-.8)/.2*.3];
    if(!s.running&&!s.ended)R.st.tint=[0,0,0,0];
    this.flyT-=dt;if(R.st.tint[3]>.12&&this.flyT<=0){this.flyT=.12;FX.add({k:'twk',x:rnd(0,W),y:rnd(H*.2,H*.9),vx:rnd(-15,15),vy:rnd(-20,5),t:0,life:rnd(1.2,2.2),s:rnd(10,18),rot:0,color:[1,.95,.5],g:0})}
    R.st.desat=s.running&&s.rollAcc*100<s.base?.25:0;
    setBar('体力',s.rollAcc,s.rollAcc*100<s.base?'#ffb347':'#6be38f',Math.round(s.rollAcc*100)+'%');
  },
  draw(s){
    const bg=this.bg();if(!bg)return;const v=this.view(),now=TIME,u=this.unit();
    R.img(bg,-this.camX,-this.camY,v.dw,v.dh);if(this.camY<0)R.img(bg,-this.camX,-1,v.dw,-this.camY+2,{sx:0,sy:0,sw:bg.naturalWidth,sh:3});
    // 前方山路上的指引闪光
    if(s.running){for(let k=1;k<=4;k++){const[nx,ny]=this.pt(this.disp+k*.012),[x,y]=this.toScreen(nx,ny),a=.5+.5*Math.sin(now*5-k);R.img(IMG['prop-sparkle'],x-8*u,y-12*u,16*u,16*u,{add:true,alpha:a*.7,rot:now+k})}}
    for(let i=1;i<=3;i++){const[nx,ny]=this.pt(i/4),[x,y]=this.toScreen(nx,ny),got=S.stars[i-1],tw=120*u,th=tw*320/464,tx=x+30*u;
      if(got){const f=.55+Math.sin(now*9+i*3)*.12+Math.sin(now*23+i)*.06;R.img(IMG.dot,tx+tw*.1-th,y-th*1.5,th*2.4,th*2.2,{color:[1,.75,.35],alpha:f*(.5+R.st.tint[3]*1.6),add:true})}
      R.img(IMG[got?'prop-tent-lit':'prop-tent'],tx,y-th*.9,tw,th,{wob:.12,ph:i});
      for(let k=0;k<3;k++){const pop=this.starPop[i-1],ss=28*u*(1+pop*Math.sin(pop*Math.PI)*.8),on=got&&k<got;R.img(IMG[on?'prop-star':'prop-star-gray'],tx+tw/2-28*u*1.6+k*28*u*1.1-(ss-28*u)/2,y-th*.9-28*u*1.2-(ss-28*u)/2+(on?Math.sin(now*3+k)*2*u:0),ss,ss,{alpha:got?1:.7,rot:on?Math.sin(now*2+k)*.15:0})}}
    {const[nx,ny]=this.pt(1),[x,y]=this.toScreen(nx,ny),fh=150*u;spr(IMG['prop-flag'],x+fh*.29,y,fh,{wob:this.win?1:.45,ph:1.3})}
    const[x,y]=this.heroXY(),[, ,left]=this.pt(this.disp),hh=150*u;let pose='stand';
    if(this.slip>0)pose='slip';else if(this.cheer>0||this.jump)pose='cheer';else if(s.running&&Math.abs(s.prog-this.disp)>.002)pose=s.rollAcc*100<s.base?'climb':(Math.floor(this.step)%2?'walk1':'walk2');
    const im=IMG['hiker-'+pose],ph=this.step%1,walk=pose.startsWith('walk');
    const bob=walk?Math.abs(Math.sin(ph*Math.PI))*6*u:0,jumpY=this.jump?Math.sin(this.jump*Math.PI)*hh*.35:0;
    const sq=this.land.x*.06+(walk?Math.sin(ph*Math.PI*2)*.025:Math.sin(now*2.4)*.012)-(this.jump?Math.sin(this.jump*Math.PI)*.08:0);
    const lean=walk?.05+clamp(s.speed/s.target,0,1.6)*.07:pose==='slip'?-.18+Math.sin(now*30)*.05:0;
    const tier=tierOf(s.combo);
    R.img(IMG.dot,x-hh*.32,y-8*u,hh*.64,16*u,{color:[0,0,0],alpha:.32*(1-jumpY/hh)});
    if(tier>0){R.img(IMG.dot,x-hh*.8,y-hh*1.25-jumpY,hh*1.6,hh*1.6,{color:tierColor(tier),alpha:.4+Math.sin(now*6)*.15,add:true});if(Math.random()<.15*tier)FX.sparkle(x+rnd(-.4,.4)*hh,y-rnd(.2,1)*hh,rnd(12,22),.5,tierColor(tier))}
    if(R.st.tint[3]>.25)R.img(IMG.dot,x-hh,y-hh*1.4,hh*2,hh*2,{color:[1,.85,.5],alpha:.3,add:true});
    if(s.running&&s.speed>=s.target&&walk){for(let k=0;k<3;k++){const ly=y-hh*(.3+k*.2);R.img(IMG.streak,left?x+hh*.3:x-hh*.3-hh*.6,ly,hh*.6,2.5,{alpha:.55,add:true,flip:!left})}}
    spr(im,x,y-bob-jumpY,hh,{flip:left,sq,lean});
  }};

/* ---------- v1 游戏三：极速赛道 ---------- */
const TRACK_BANDS=[[0,.25,.1,1],[.25,.455,.38,0],[.455,.70,.8,0],[.70,1,1,0]];
const race1={
  reset(){this.disp=0;this.ghost=0;this.nitro=0;this.boost=0;this.lead=null;this.t=0;this.vel=0;this.acc=0;this.susp={x:0,v:0};this.pitch={x:0,v:0};this.trail=[];this.puffT=0;this.lineT=0;this.bumpT=0;this.crowd=0;this.passed=0;this.win=false},
  L(){return W*8},
  onHit(){this.nitro=Math.min(15,this.nitro+1);if(this.nitro>=15){this.nitro=0;this.boost=2.4;banner('氮气加速！');FX.punch(.06,this.px,this.py);FX.shake=7;this.pitch.v-=1.2;R.ripple(this.px,this.py,1.2,260,.7)}},
  onMiss(){this.nitro=Math.max(0,this.nitro-5);floatText('打滑',this.px,this.py-this.kh,'bad');this.pitch.v+=.9;this.susp.v-=60;for(let k=0;k<4;k++)FX.smoke(this.px-this.kw*.3,this.py+this.kh*.3,this.kh*rnd(.3,.45),-rnd(60,140),-rnd(10,40),.8,'kart-smoke',[.7,.7,.72],.9)},
  onStage(i){this.crowd=1;FX.burst(this.px,this.py,C.gold,20,220,6)},
  onEnd(win){if(win){this.win=true;this.crowd=1;FX.punch(.08,this.px,this.py);for(let k=0;k<8;k++)setTimeout(()=>{FX.confetti(rnd(W*.1,W*.9),H*.25,30,300);R.ripple(rnd(0,W),H*.4,1,180,.8)},k*160)}},
  get winTitle(){return this.disp>=this.ghost?'冲线！赢了目标车':'冲线！'},
  layout(){const bg=IMG['bg-track'],bh=H,bw=bh*bg.naturalWidth/bg.naturalHeight,road=bh*.84,kh=bh*.21;this.kh=kh;const k=IMG['kart-kart'];this.kw=kh*k.naturalWidth/k.naturalHeight;this.px=W*.3;this.py=road;return{bg,bh,bw,road,kh}},
  update(dt,s){
    if(!IMG['bg-track'])return;this.t+=dt;const L=this.L();
    const prev=this.disp;this.disp+=(s.prog-this.disp)*Math.min(1,dt*5);const v=(this.disp-prev)*L/Math.max(dt,1e-3);this.acc=(v-this.vel)/Math.max(dt,1e-3);this.vel=v;
    const gp=s.running||s.ended?Math.min(1,s.elapsed/60*s.target/s.len):0;this.ghost+=(gp-this.ghost)*Math.min(1,dt*5);
    this.boost=Math.max(0,this.boost-dt);this.crowd=Math.max(tierOf(s.combo)/4,this.crowd-dt*.5);
    this.layout();const speedK=clamp(this.vel/(W*.9),0,2);
    // 悬挂：路面颠簸 + 加减速俯仰
    this.bumpT-=dt;if(this.bumpT<=0&&this.vel>20){this.bumpT=rnd(.15,.45);this.susp.v-=rnd(20,60)*(.5+speedK)}
    spring(this.susp,0,dt,300,10);spring(this.pitch,clamp(-this.acc*.00003,-.06,.06)-(this.boost>0?.05:0),dt,120,9);
    // 尾气、轮胎尘土、速度线
    this.puffT-=dt;if(this.puffT<=0&&s.running){this.puffT=this.boost>0?.03:clamp(.2-speedK*.08,.05,.25);
      const ex=this.px-this.kw*.46,ey=this.py-this.kh*.42;
      if(this.boost>0){FX.burst(ex,ey,Math.random()<.5?C.orange:C.gold,2,180,4,.35)}
      else FX.smoke(ex,ey,this.kh*rnd(.16,.24),-rnd(40,90)-this.vel*.25,-rnd(8,25),.7,'kart-smoke',[.92,.92,.95],.55);
      if(speedK>.3)FX.smoke(this.px-this.kw*.25,this.py-this.kh*.06,this.kh*rnd(.12,.2),-this.vel*.4-40,-rnd(5,20),.45,'prop-dust',[.85,.75,.6],.5)}
    this.lineT-=dt;const lineRate=this.boost>0?.012:speedK>.4?.08/speedK:99;if(this.lineT<=0){this.lineT=lineRate;FX.line(W+rnd(0,40),rnd(H*.08,H*.95),rnd(60,180)*(this.boost>0?1.6:1),-(900+this.vel*1.5)*(this.boost>0?1.6:1),.5,this.boost>0?.6:.32,this.boost>0?[1,.9,.6]:null)}
    // 残影
    if(this.boost>0){this.trail.unshift({x:this.px,y:this.py+this.susp.x});if(this.trail.length>5)this.trail.pop()}else this.trail.length=0;
    // 超车、过检查点
    if(s.running&&s.typed>5){const ahead=this.disp>=this.ghost;if(this.lead!=null&&ahead!==this.lead){banner(ahead?'超车！':'被目标车追上了',!ahead);if(ahead){FX.hitstop(.07);FX.punch(.07,this.px,this.py);this.crowd=1;FX.confetti(this.px,this.py-this.kh,20,260)}else FX.shake=5}this.lead=ahead}
    const pass=Math.floor(this.disp*4+1e-6);if(pass>this.passed&&pass<=4){this.passed=pass;const ax=(pass/4)*L-(this.disp*L-this.px);FX.confetti(ax,H*.35,40,360)}
    R.st.rb=[this.boost>0?.055:speedK>.6?.02*speedK:0,this.px/W,(this.py-this.kh*.5)/H];
    R.st.tint=s.running&&s.leftFrac<.2?[.9,.1,.1,.06+Math.sin(TIME*5.5)*.05]:[0,0,0,0];
    CAM.tz=this.boost>0?1.05:1;CAM.tfx=this.px+W*.1;CAM.tfy=this.py-this.kh;
    setBar(this.boost>0?'加速中':'氮气',this.boost>0?this.boost/2.4:this.nitro/15,this.boost>0?'#ffd34d':'#59c8ff',this.boost>0?'':`${this.nitro}/15`);
  },
  draw(s){
    const g=this.layout(),{bg,bh,bw,road,kh}=g;if(!bg)return;const L=this.L(),camX=this.disp*L-this.px,now=TIME,iw=bg.naturalWidth,ih=bg.naturalHeight,kw=this.kw;
    // 多层视差：云最慢、山次之、看台、路面最快；云自己也在飘
    for(const[a,b,f,drift]of TRACK_BANDS){const off=camX*f+(drift?this.t*14:0),y0=a*bh-(a===0?30:0),y1=b*bh+(b===1?30:0),sy=a*ih,shh=(b-a)*ih;
      for(let x=-(((off%bw)+bw)%bw)-bw;x<W+bw;x+=bw)R.img(bg,x,y0,bw+1,y1-y0+1,{sx:0,sy:a===0?0:sy,sw:iw,sh:a===0?b*ih:(b===1?shh:shh)})}
    // 看台观众跟着连击、超车欢呼（分成小列错峰跳）
    {const off=camX*.8,a=.495,b=.645,cols=40,cw=bw/cols,amp=1.2+this.crowd*6;const base=-(((off%bw)+bw)%bw)-bw;
      for(let x=base;x<W+bw;x+=bw)for(let i=0;i<cols;i++){const cx=x+i*cw;if(cx>W||cx+cw<0)continue;const dy=-Math.abs(Math.sin(this.t*(7+this.crowd*5)+i*.9+Math.floor((x-base)/bw)*2))*amp;
        R.img(bg,cx,a*bh+dy,cw+.6,(b-a)*bh,{sx:i*iw/cols,sy:a*ih,sw:iw/cols,sh:(b-a)*ih})}}
    const arch=(p,name,got)=>{const x=p*L-camX,ah=bh*.42;if(x<-ah||x>W+ah)return;const im=IMG[name],aw=ah*im.naturalWidth/im.naturalHeight;
      if(got)R.img(IMG.dot,x-ah*.7,road-ah*1.05,ah*1.4,ah*1.2,{color:C.gold,alpha:.35+Math.sin(now*6)*.1,add:true});spr(im,x,road+kh*.42,ah,{wob:.18,ph:p*9})};
    for(let i=1;i<=3;i++)arch(i/4,'kart-checkpoint',S.stars[i-1]);arch(1,'kart-finish',S.stars[3]);
    const kim=IMG['kart-kart'];
    // 目标车：半透明 + 闪烁
    const gx=this.ghost*L-camX;if(gx>-kw&&gx<W+kw){R.img(IMG.dot,gx-kw*.55,road-kh*.95,kw*1.1,kh,{color:[.4,.8,1],alpha:.25,add:true});spr(kim,gx,road-kh*.1+Math.sin(now*11)*2,kh*.9,{alpha:.42+Math.sin(now*9)*.08,color:[.6,.85,1],flash:.25})}
    else if(s.running){floatGhostHint(gx>W?'目标车在前方':'目标车在后方')}
    const px=this.px,py=road+this.susp.x*.6,sq=clamp(-this.susp.x*.004,-.06,.06);
    R.img(IMG.dot,px-kw*.55,road-kh*.06,kw*1.1,kh*.16,{color:[0,0,0],alpha:.45});
    for(let k=this.trail.length-1;k>=1;k--){const p=this.trail[k];spr(kim,px-k*kw*.16,road+(p.y-this.py)*.6,kh,{alpha:.28*(1-k/6),add:true,color:[.4,.85,1],rot:this.pitch.x})}
    if(this.boost>0){const fim=IMG['kart-flame'],fh=kh*.6*(1+Math.sin(now*47)*.15),fw=fh*fim.naturalWidth/fim.naturalHeight*(1+Math.sin(now*31)*.12);R.img(fim,px-kw*.48-fw,py-kh*.62,fw,fh,{add:true,wob:.4});R.img(IMG.dot,px-kw*.9,py-kh*.8,kw*.8,kh*.8,{color:[1,.6,.25],alpha:.5,add:true})}
    const tier=tierOf(s.combo);if(tier)R.img(IMG.dot,px-kw*.75,py-kh*1.25,kw*1.5,kh*1.5,{color:tierColor(tier),alpha:.35+Math.sin(now*7)*.1,add:true});
    spr(kim,px,py+kh*.22,kh,{rot:this.pitch.x,sq});
    const diff=Math.round((this.disp-this.ghost)*s.len);
    if(s.running&&s.typed>4)hudText(diff>=0?`领先 ${diff} 字`:`落后 ${-diff} 字`,diff>=0?'#8dffb4':'#ffb4ad');else hudText('');
  }};
let hintT=0;function floatGhostHint(t){if(performance.now()-hintT>2500){hintT=performance.now();floatText(t,W*.75,H*.35,'')}}
function hudText(t,col){const e=$('gbarR');if(t){e.textContent=($('gbarR').dataset.base||'')+'  '+t;e.className=col==='#8dffb4'?'lead':'lag'}else e.className=''}

/* ---------- v1 游戏四：勇者斗魔王 ---------- */
const TORCH=[[.06,.33],[.845,.36]];
const boss1={
  reset(){this.disp=0;this.lunge=0;this.hurtT=0;this.flash=0;this.shield=0;this.slashes=[];this.dead=0;this.jelly={x:0,v:0};this.knock={x:0,v:0};this.kSq={x:0,v:0};this.wob=.25;this.trail=[];this.emberT=0;this.steamT=0;this.swell={x:0,v:0};this.t=0},
  geo(){const bg=IMG['bg-castle'],m=cover(bg,0,0,W,H,.5,.62),floor=Math.min(H-10,m.oy+m.dh*.9);return{bg,m,floor,kh:H*.42,bh:H*.5,kx:W*.22,bx:W*.7}},
  onHit(c){const s=stats(),crit=c>=20&&c%5===0,mult=(1+Math.min(c,50)/25)*(s.speed>=s.target?2:1)*(crit?2:1),dmg=Math.round(10*mult),g=this.geo();
    this.lunge=1;this.flash=.12;this.jelly.v-=crit?9:5;this.knock.v+=crit?260:120;this.wob=Math.min(1.4,this.wob+(crit?.8:.35));this.slashes.push({t:0,rot:rnd(-.6,.6),crit});
    const by=g.floor-g.bh*.5;floatText((crit?'暴击 ':'')+'-'+dmg,g.bx+rnd(-60,60),by-g.bh*.2,crit?'big':'');
    FX.burst(g.bx-g.bh*.2,by,crit?C.gold:C.blue,crit?18:6,crit?320:200,crit?6:4,.45);
    if(crit){FX.hitstop(.08);FX.punch(.07,g.bx,by);R.st.ca=1;R.ripple(g.bx,by,1.2,180,.5);FX.shake=8}},
  onMiss(){this.hurtT=.4;this.shield=.55;this.kSq.v+=4;const g=this.geo();floatText('格挡！',g.bx,g.floor-g.bh*1.05,'bad');FX.shake=5;FX.burst(g.bx-g.bh*.35,g.floor-g.bh*.5,C.blue,10,220,4,.4)},
  onStage(i){if(i<4){const names=['','魔王进入愤怒形态！','魔王狂暴了！','最后一击！'];banner(names[i]);FX.shake=12;const g=this.geo();this.swell.v+=6;this.flash=.3;FX.punch(.06,g.bx,g.floor-g.bh*.5);FX.burst(g.bx,g.floor-g.bh*.5,C.purple,26,280,6);R.ripple(g.bx,g.floor-g.bh*.5,1.4,300,.8)}},
  onEnd(win){if(win){this.dead=.001;const g=this.geo();CAM.tz=1.08;CAM.tfx=(g.kx+g.bx)/2;CAM.tfy=g.floor-g.bh*.5;for(let k=0;k<8;k++)setTimeout(()=>{FX.confetti(rnd(W*.2,W*.9),H*.2,30,320);R.ripple(g.bx,g.floor-g.bh*.4,1.2,220,.7)},k*150)}},
  winTitle:'魔王被打败了！',
  update(dt,s){
    if(!IMG['bg-castle'])return;this.t+=dt;const g=this.geo();
    this.disp+=(s.prog-this.disp)*Math.min(1,dt*5);this.lunge=Math.max(0,this.lunge-dt/.24);this.hurtT=Math.max(0,this.hurtT-dt);this.flash=Math.max(0,this.flash-dt);this.shield=Math.max(0,this.shield-dt);
    spring(this.jelly,0,dt,160,6);spring(this.knock,0,dt,90,10);spring(this.kSq,0,dt,260,12);spring(this.swell,0,dt,70,7);this.wob=Math.max(.22,this.wob-dt*.9);
    for(const sl of this.slashes)sl.t+=dt/.24;this.slashes=this.slashes.filter(x=>x.t<1);if(this.dead)this.dead+=dt;
    R.st.ca=Math.max(0,R.st.ca-dt*4);
    // 火把火星、狂暴蒸汽
    this.emberT-=dt;if(this.emberT<=0){this.emberT=.08;for(const[tx,ty]of TORCH)if(Math.random()<.5)FX.ember(g.m.ox+tx*g.m.dw+rnd(-6,6),g.m.oy+ty*g.m.dh,Math.random()<.5?C.orange:C.gold)}
    const rage=s.running&&s.leftFrac<.25;
    this.steamT-=dt;if((rage||S.seg>=2)&&!this.dead&&this.steamT<=0){this.steamT=.12;for(const side of[-1,1])FX.smoke(g.bx+side*g.bh*.33,g.floor-g.bh*1.02,g.bh*rnd(.1,.16),side*rnd(10,30),-rnd(60,110),.9,'kart-smoke',rage?[1,.6,.6]:[.9,.9,.95],.6)}
    if(this.lunge>0){const p=1-this.lunge,o=(p<.3?p/.3:1-(p-.3)/.7);this.trail.unshift(o);if(this.trail.length>5)this.trail.pop()}else this.trail.length=0;
    R.st.tint=rage?[.8,.05,.1,.12+Math.sin(TIME*5)*.05]:[0,0,0,0];
    if(!this.dead){CAM.tz=1.02+.01*Math.sin(this.t*.7);CAM.tfx=W*.5;CAM.tfy=H*.55}
    setBar('魔王血量',1-this.disp,rage?'#ff4d5e':'#c86bff',Math.round((1-this.disp)*100)+'%  ·  怒气 '+Math.round((1-s.leftFrac)*100)+'%');
  },
  draw(s){
    const g=this.geo(),{bg,m,floor,kh,kx,bx}=g;if(!bg)return;const now=TIME,tier=tierOf(s.combo);
    R.img(bg,m.ox-20,m.oy-20,m.dw+40,m.dh+40);
    for(const[i,[tx,ty]]of TORCH.entries()){const f=.55+Math.sin(now*11+i*2)*.12+Math.sin(now*27+i)*.08,r=m.dw*.12*(1+Math.sin(now*7+i)*.08);R.img(IMG.dot,m.ox+tx*m.dw-r,m.oy+ty*m.dh-r*.9,r*2,r*2,{color:[1,.62,.28],alpha:f,add:true})}
    // 勇者：冲刺斩击 + 残影
    const p=1-this.lunge,lo=this.lunge>0?(p<.3?p/.3:1-(p-.3)/.7):0,dist=(bx-kx)*.38,kxx=kx+lo*dist-(this.hurtT>0?14*this.hurtT/.4:0);
    let kp='idle';if(this.hurtT>0)kp='hurt';else if(this.lunge>0)kp='slash';else if(tier>=2||this.dead)kp='power';
    const kim=IMG['knight-'+kp];
    R.img(IMG.dot,kxx-kh*.3,floor-kh*.05,kh*.6,kh*.1,{color:[0,0,0],alpha:.45});
    if(tier||this.dead){R.img(IMG.dot,kxx-kh*.75,floor-kh*1.25,kh*1.5,kh*1.5,{color:this.dead?C.gold:tierColor(tier),alpha:.45+Math.sin(now*7)*.15,add:true});if(Math.random()<.25*(tier||2))FX.sparkle(kxx+rnd(-.35,.35)*kh,floor-rnd(.1,1)*kh,rnd(14,26),.6,tierColor(tier||1))}
    for(let k=this.trail.length-1;k>=1;k--)spr(kim,kx+this.trail[k]*dist-k*6,floor,kh,{alpha:.22*(1-k/6),add:true,color:[.45,.75,1]});
    spr(kim,kxx,floor,kh,{sq:this.kSq.x*.05+Math.sin(now*3)*.012,lean:this.lunge>0?.12:0,color:this.hurtT>0?[1,.7,.7]:null});
    // 魔王：果冻形变 + 受击压扁 + 击退
    const rage=s.running&&s.leftFrac<.25,state=this.dead?'down':(rage||S.seg>=2)?'rage':S.seg>=1?'angry':'calm';
    const sim=IMG['slime-'+state];let bh=g.bh*(state==='rage'?1.08:1)*(1+this.swell.x*.04);
    const melt=this.dead?clamp((this.dead-1)*.9,0,1):0,bxx=bx+this.knock.x*.12+(rage?Math.sin(now*40)*3:0);
    const sq=clamp(-this.jelly.x*.03,-.25,.25)+Math.sin(now*2.6)*.03+melt*.75;
    if(melt<1){R.img(IMG.dot,bxx-bh*.55,floor-bh*.07,bh*1.1,bh*.16,{color:[0,0,0],alpha:.4*(1-melt)});
      spr(sim,bxx,floor+bh*.02,bh,{sq,wob:this.wob+melt*1.5,ph:.7,flash:this.flash>0?.6:0,alpha:1-melt*.6});
      if(this.shield>0)R.img(IMG.ring,bxx-bh*.68,floor-bh*1.12,bh*1.36,bh*1.36,{alpha:this.shield*1.5,add:true,color:[.6,.85,1],wob:.5})}
    for(const sl of this.slashes){const a=1-sl.t,sz=bh*(sl.crit?1.45:1.1)*(0.8+sl.t*.4);R.img(IMG.slash,bxx-sz/2-bh*.12,floor-bh*.55-sz/2,sz,sz,{alpha:a,add:true,rot:sl.rot+sl.t*1.2,color:sl.crit?[1,.85,.4]:[.75,.9,1]})}
  }};
const GAMES1={pixel,climb:climb1,race:race1,boss:boss1};

/* ================= v2 游戏二~四：古迹奔跑、极速赛道、勇者斗魔王（Three.js 程序化 3D，见 v3d/） =================
   这三个游戏不走上面的精灵渲染器：v3d/index.js 管一个独立的 WebGLRenderer（或 2D 矢量兜底），
   这里只把打字事件（打对、打错、过关、结束）转给它。 */
const V3D=createV3D({cv3d:$('cv3d'),cvvec:$('cvvec'),THREE,quality,
  ctx:{floatText,banner,setBar,tierOf,S,stats},
  onMode:(k,why)=>{if(game().is3d)opts.onQuality?.(k,why)}});
V3D.setPlayer(opts.playerName,opts.playerGender);
const climb=V3D.adapter('climb'),race=V3D.adapter('race'),boss=V3D.adapter('boss');
const GAMES={pixel,climb,race,boss};

/* ================= 主循环 + 自适应画质 ================= */
let last=performance.now(),accT=0,lastDock=0;
function loop(now){
  if(!alive)return;
  requestAnimationFrame(loop);
  const raw=(now-last)/1000;last=now;
  syncHint();
  if(game().is3d){loop3d(now,raw);return}
  accT+=raw;if(accT<1/32)return;const dt=Math.min(.1,accT);accT=0;
  if(document.hidden||!root.offsetParent||!assetsReady)return;
  if(S.running)S.elapsed=(performance.now()-S.start)/1000;
  const s=stats(),g=game();
  // 自动模式：特效版持续跑不到 20 帧就降成普通版
  if(quality==='auto'&&R.kind==='gl'&&!autoChecked){frameLog.push(dt);if(frameLog.length>90){const avg=frameLog.slice(30).reduce((a,b)=>a+b,0)/(frameLog.length-30);autoChecked=true;if(avg>.05)useRenderer('2d','电脑较慢，已自动切换')}}
  let gdt=dt;if(FX.stop>0){FX.stop-=dt;gdt=dt*.05}
  TIME+=gdt;
  g.update?.(gdt,s);FX.update(gdt);camUpdate(dt);
  R.begin(camView());
  g.draw(s);FX.draw();
  R.end();
  glSelfCheck(dt);
  mood(s);
  if(now-lastDock>200){lastDock=now;renderDock()}
}


// 3D 游戏：不锁 32 帧，每帧 dt 封顶 0.05 秒；游戏区藏起来超过 2 秒（专注模式等）就释放 3D 资源，回来再重建
let hiddenFor=0;
function loop3d(now,raw){
  if(document.hidden||!root.offsetParent){hiddenFor+=raw;if(hiddenFor>2)V3D.suspend();return}
  hiddenFor=0;if(V3D.suspended){V3D.resume();V3D.resize(W,H)}
  if(!assetsReady)return;
  if(S.running)S.elapsed=(performance.now()-S.start)/1000;
  const s=stats();V3D.frame(Math.min(.05,Math.max(0,raw)),s);
  mood(s);
  if(now-lastDock>200){lastDock=now;renderDock()}
}

/* ================= 对外接口 ================= */
function setOpts(o){
  if(!o)return;
  for(const k of ['mode','diff','limit','targetSpeed','starBase'])if(o[k]!=null)S[k]=o[k];
}
function prepare(o){if(S.running)return;setOpts(o);renderDock()}
function start(o){
  setOpts(o);
  Object.assign(S,{target:o.target||'',typed:'',running:true,ended:false,start:performance.now(),elapsed:0,combo:0,maxCombo:0,recent:[],missAt:new Set(),seg:0,segStart:{t:0,typed:0,correct:0},stars:[],segStats:[],hits:0,misses:0});
  hideSettle();syncChips();resetGame('start');renderStars();renderDock();banner('出发！');
}
function input(v){
  if(!S.running)return;
  v=v||'';const old=S.typed;
  if(v.length>old.length){
    const t=Array.from(S.target);
    for(let i=old.length;i<v.length&&i<t.length;i++){
      if(v[i]===t[i]){S.combo++;S.hits++;S.maxCombo=Math.max(S.maxCombo,S.combo);S.recent.push(1);onHitCommon();
        // 这个位置之前打错过，学生删掉后重新打对了：通知游戏把对应的坏块修好
        if(S.missAt.has(i)){S.missAt.delete(i);game().onFix?.(i)}}
      else{const lost=S.combo;S.combo=0;S.misses++;S.recent.push(0);S.missAt.add(i);onMissCommon(lost,i)}
      if(S.recent.length>30)S.recent.shift();
    }
  }
  S.typed=v;checkSeg();renderDock();
}
function end(){
  if(!S.running)return null;
  S.elapsed=Math.min(S.limit*60,(performance.now()-S.start)/1000);
  S.running=false;S.ended=true;syncChips();
  const s=stats(),win=s.prog>=1;
  game().onEnd?.(win);renderDock();
  setTimeout(()=>alive&&showSettle(s,win),win?1400:600);
  return {stars:finalStars(s),maxCombo:S.maxCombo};
}
// 作废这一局（页面「结束，不记成绩」、停止演示）：进度、连击、星星清零，同一幅画 / 同一条赛道从头摆好，不弹成绩框，游戏标签马上解锁
function abort(){if(!S.running)return;Object.assign(S,{running:false,ended:false,typed:'',elapsed:0,combo:0,seg:0,stars:[],segStats:[],missAt:new Set(),recent:[]});syncChips();hideSettle();resetGame(true);renderStars();renderDock()}
function setGames(list,id){cfg.games=(list||[]).slice();if(id!=null)S.gameId=id;syncChips();if(!S.running){hideSettle();resetGame()}}
function destroy(){alive=false;try{R.dispose?.()}catch{}try{V3D.dispose()}catch{}}

useRenderer(...pickRenderer());
applySkin(skin);
setGames(opts.games||[],opts.gameId);
renderStars();renderDock();
baseLoad=loadAssets().then(()=>{baseReady=true});
const ready=baseLoad.then(()=>{if(!alive)return;resetGame(true)});
requestAnimationFrame(loop);
// three.js 下载完再调用：画面从普通版无缝换成特效版（帧数不够仍会自动退回普通版）
function upgradeGL(T){if(!T||THREE||!alive)return;THREE=T;V3D.setTHREE(T);if(!game().is3d&&quality!=='2d'&&!glBroken&&canGL())useRenderer('gl');if(assetsReady)requestAnimationFrame(resize)}
function setPlayer(name,gender){V3D.setPlayer(name,gender)}
return {upgradeGL,setPlayer,setVer,get ver(){return ver},prepare,start,input,end,abort,setGames,setSkin:applySkin,setQuality,resize:()=>resize(),destroy,ready,get gameId(){return S.gameId}};
}
