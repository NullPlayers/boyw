const $=s=>document.querySelector(s),v=s=>$(s).value,esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const TABS={home:'Home',deploys:'Deploys',token:'API Token',project:'Project',account:'Account'};
let S=localStorage.getItem('boyw')||'',edit=null;
const say=t=>{const m=$('#msg');m.textContent=t;m.hidden=false;clearTimeout(say.t);say.t=setTimeout(()=>m.hidden=true,4000)};
const keep=r=>{if(r.session){S=r.session;localStorage.setItem('boyw',S)}};
async function api(path,method='GET',body){const r=await fetch((window.BOYW_API||'')+'/api/'+path,{method,headers:{'content-type':'application/json',...(S&&{authorization:'Bearer '+S})},body:body&&JSON.stringify(body)});
const d=await r.json().catch(()=>({error:'API belum nyambung. Cek config.js.'}));if(!r.ok||d.error){if(r.status==401&&S){S='';localStorage.removeItem('boyw')}throw Error(d.error||'Gagal '+r.status)}return d}
const run=f=>async e=>{if(e)e.preventDefault();try{await f(e)}catch(x){say(x.message)}};
const btn=(t,a,id='',c='')=>`<button class="${c}" data-a="${a}" data-id="${esc(id)}">${t}</button>`;
const date=s=>s?new Date(s).toLocaleString('id-ID'):'belum pernah';
const STARTER={worker:`export default {
  async fetch(request) {
    return new Response("Halo dari BOYW");
  }
}`,mcp:`export default {
  async fetch(request) {
    if (request.method !== "POST") return new Response("MCP server", { status: 405 });
    const { id, method, params } = await request.json();
    if (id === undefined) return new Response(null, { status: 202 });
    let result = {};
    if (method === "initialize") result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "boyw-mcp", version: "1.0.0" } };
    if (method === "tools/list") result = { tools: [{ name: "halo", description: "Sapa balik", inputSchema: { type: "object" } }] };
    if (method === "tools/call") result = { content: [{ type: "text", text: "Halo!" }] };
    return Response.json({ jsonrpc: "2.0", id, result });
  }
}`,html:'<h1>Halo dunia</h1>'};
const V={
async home(){let h='<h1>Bring out your Workers</h1><p>Tempel script, kasih nama, dapet alamat sendiri di nama.boyw.pages.dev.</p>';
if(!S)return h+'<a href="#account"><button>Masuk atau daftar</button></a>';
const [s,a]=await Promise.all([api('stats'),api('activity')]);
return h+`<a href="#deploys"><button>Deploy script</button></a><section class="stat"><p><b>${s.deploys}</b>deploy</p><p><b>${s.live}</b>live</p><p><b>${s.building}</b>building</p><p><b>${s.tokens}</b>token</p></section><section><h2>Aktivitas</h2>${a.activity.slice(0,8).map(x=>`<p>${esc(x.text)}<br><small>${date(x.t)}</small></p>`).join('')||'<p>Belum ada.</p>'}</section>`},
async deploys(){const d=await api('deploys');const e=edit;
return `<h1>Deploys</h1><h3>${e?'Edit '+esc(e.deploy.name):'Deploy baru'}</h3><form id="fd">${e?'':`<input id="name" placeholder="nama, mis. mcp" required pattern="[a-z0-9\\-]{3,28}"><small id="cek"></small><select id="tpl"><option value="worker">Worker</option><option value="mcp">MCP server</option><option value="html">Halaman HTML</option></select><input id="desc" placeholder="Deskripsi (opsional)" maxlength="120">`}<textarea id="code" aria-label="Script" spellcheck="false">${esc(e?e.code:STARTER.worker)}</textarea><button>${e?'Simpan versi baru':'Deploy'}</button>${e?btn('Batal','cancel','','k'):''}</form><section><h2>Punya lu (${d.deploys.length}/${d.limit})</h2><input id="cari" placeholder="Cari deploy">${d.deploys.map(r=>`<div class="row" data-n="${esc(r.name)}"><h3>${esc(r.name)} v${r.version}</h3><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a><br>Status: ${esc(r.status)}<br>${esc(r.description)}<br>${btn('Edit','edit',r.name)}${btn('Cek status','status',r.name,'k')}${btn('Riwayat','history',r.name,'k')}${btn('Salin URL','copy',r.url,'k')}${btn('Hapus','del',r.name,'k')}<div class="h"></div></div>`).join('')||'<p>Kosong. Deploy script pertama lu di atas.</p>'}</section>`},
async token(){const d=await api('tokens');return `<h1>API Token</h1><form id="ft"><input id="tn" placeholder="Nama token" maxlength="40"><p>${['read','deploy','delete'].map(s=>`<label><input type="checkbox" value="${s}" ${s!='delete'?'checked':''}> ${s} </label>`).join('')}</p><select id="exp"><option value="30">30 hari</option><option value="90">90 hari</option><option value="never">Tanpa kadaluarsa</option></select><button>Buat token</button></form><div id="new"></div><section>${d.tokens.map(t=>`<div class="row"><h3>${esc(t.name)}</h3>${esc(t.preview)}<br>Izin: ${t.scopes.join(', ')}<br>Dipakai: ${date(t.lastUsed)}<br>${t.exp?'Habis: '+date(t.exp)+'<br>':''}${btn('Cabut','revoke',t.id,'k')}</div>`).join('')||'<p>Belum ada token.</p>'}</section>`},
async project(){const p=await api('project'),u=window.BOYW_API||location.origin;return `<h1>Project</h1><div class="row">Domain: ${esc(p.domain)}<br>Repo: ${esc(p.repo||'belum diset')}<br>Versi: ${esc(p.version)}<br>Maks deploy: ${p.limits.maxDeploys} per akun<br>Maks ukuran: ${p.limits.maxCodeBytes/1024} KB</div><h2>Deploy dari terminal</h2><pre>curl -X POST ${esc(u)}/api/deploys \\
  -H "Authorization: Bearer BOYW-SK_..." \\
  -H "Content-Type: application/json" \\
  -d '{"name":"mcp","type":"worker","code":"export default {fetch(){return new Response(1)}}"}'</pre>`},
async account(){if(!S)return `<h1>Account</h1><form id="fa"><input id="u" placeholder="Username" autocomplete="username" required><input id="pw" type="password" placeholder="Password (min. 8)" autocomplete="current-password" required><label><input type="checkbox" id="ok"> Gw ga bakal deploy malware atau phishing (wajib buat daftar)</label><br><button value="login">Masuk</button><button class="k" value="register">Daftar</button></form>`;
const m=await api('me');return `<h1>${esc(m.user.username)}</h1><p>Gabung ${date(m.user.createdAt)}</p><form id="fp"><input id="cur" type="password" placeholder="Password sekarang" required><input id="nx" type="password" placeholder="Password baru" minlength="8"><button>Ganti password</button></form>${btn('Keluar','logout')}${btn('Keluar dari semua perangkat','all','','k')}<section><h2>Hapus akun</h2><p>Semua deploy dan token ikut hilang. Isi password sekarang di atas dulu.</p>${btn('Hapus akun','wipe','','k')}</section>`}};
let seq=0;
async function show(){let t=location.hash.slice(1);if(!TABS[t])t='home';if(!S&&(t=='deploys'||t=='token'))t='account';const n=++seq;
$('#nav').innerHTML=Object.entries(TABS).map(([k,l])=>`<a href="#${k}" class="${k==t?'cur':''}">${l}</a>`).join('');$('#nav').className='';
try{const h=await V[t]();if(n==seq)$('#app').innerHTML=h}catch(x){if(n==seq)$('#app').innerHTML=`<h1>${TABS[t]}</h1><p>${esc(x.message)}</p><a href="#account">Ke Account</a>`}}
const A={cancel:()=>{edit=null;show()},
edit:async n=>{edit=await api('deploys/'+n);await show();scrollTo(0,0)},
status:async n=>{const r=await api(`deploys/${n}/status?refresh=1`);say(n+': '+r.status);show()},
history:async(n,b)=>{const r=await api(`deploys/${n}/history`);b.parentNode.querySelector('.h').innerHTML=r.history.map(c=>`<p>${esc(c.message)}<br>${btn('Balikin','restore',n+' '+c.sha)}</p>`).join('')},
restore:async x=>{const [n,sha]=x.split(' ');await api(`deploys/${n}/restore`,'POST',{sha});say('Versi dibalikin');show()},
copy:async t=>{await navigator.clipboard.writeText(t);say('Disalin')},
del:async n=>{await api('deploys/'+n,'DELETE');say('Dihapus');show()},
revoke:async id=>{await api('tokens/'+id,'DELETE');say('Token dicabut');show()},
logout:async()=>{await api('logout','POST');S='';localStorage.removeItem('boyw');show()},
all:async()=>{keep(await api('account/signout-all','POST'));say('Perangkat lain udah keluar')},
wipe:async()=>{await api('account','DELETE',{password:v('#cur')});S='';localStorage.removeItem('boyw');say('Akun dihapus');show()}};
document.addEventListener('click',e=>{const b=e.target.closest('[data-a]');if(!b)return;e.preventDefault();const a=b.dataset.a;
if(['del','revoke','wipe'].includes(a)&&!b.dataset.sure){b.dataset.sure=1;b.textContent='Yakin? Pencet lagi';return}run(()=>A[a](b.dataset.id,b))()});
$('#burger').onclick=()=>$('#nav').classList.toggle('on');
$('header').style.zIndex=2;
document.addEventListener('submit',run(async e=>{const f=e.target.id;
if(f=='fa'){const m=e.submitter.value;keep(await api(m,'POST',{username:v('#u'),password:v('#pw'),agree:$('#ok').checked}));location.hash='home';show()}
if(f=='fd'){const code=v('#code');if(edit){await api('deploys/'+edit.deploy.name,'PUT',{code});edit=null}else await api('deploys','POST',{name:v('#name'),type:v('#tpl')=='html'?'static':'worker',description:v('#desc'),code});say('Terkirim, lagi dibuild');show()}
if(f=='ft'){const r=await api('tokens','POST',{name:v('#tn'),expires:v('#exp'),scopes:[...document.querySelectorAll('#ft :checked[type=checkbox]')].map(c=>c.value)});await show();$('#new').innerHTML=`<div class="row">Salin sekarang, cuma muncul sekali:<pre>${esc(r.token)}</pre>${btn('Salin token','copy',r.token)}</div>`}
if(f=='fp'){keep(await api('account/password','POST',{current:v('#cur'),next:v('#nx')}));say('Password diganti');e.target.reset()}}));
let w;document.addEventListener('input',e=>{const t=e.target;
if(t.id=='cari')document.querySelectorAll('[data-n]').forEach(r=>r.hidden=!r.dataset.n.includes(t.value.toLowerCase()));
if(t.id=='name'){clearTimeout(w);w=setTimeout(run(async()=>{const r=await api('check-name?name='+encodeURIComponent(t.value));$('#cek').textContent=r.available?'Nama bisa dipakai':r.reason}),400)}});
document.addEventListener('change',e=>{if(e.target.id=='tpl')$('#code').value=STARTER[e.target.value]});
addEventListener('hashchange',()=>{edit=null;show()});show();
