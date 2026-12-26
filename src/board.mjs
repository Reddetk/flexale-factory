import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { parseFrontMatter } from "./dispatch.mjs";

function titleOf(md, fallback) {
  const m = /^#\s+(.+)$/m.exec(md || "");
  return m ? m[1].trim() : fallback;
}

function readDir(dir, filter = () => true) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(filter);
}

export function loadBoard({ root, workspace }) {
  const ticketsDir = join(workspace, "team", "tickets");
  const tickets = [];
  for (const f of readDir(ticketsDir, (n) => /^T-\d{4}\.md$/.test(n))) {
    const text = readFileSync(join(ticketsDir, f), "utf8");
    const fm = parseFrontMatter(text).fields;
    tickets.push({
      id: fm.ticket || basename(f, ".md"),
      title: fm.title || "",
      state: fm.state || "?",
      type: fm.type || "",
      owner: fm.owner || "",
      area: fm.area || "",
      priority: fm.priority || "",
      plan_ref: fm.plan_ref || "",
      sprint: fm.sprint || "",
      reviewed_by: fm.reviewed_by || "",
      file: `team/tickets/${f}`,
    });
  }
  const order = ["To Do", "In Progress", "In Dev", "In Review", "In QA", "To Test", "Blocked", "Done", "Closed", "Verified"];
  const columns = {};
  for (const st of order) if (tickets.some((t) => t.state === st)) columns[st] = [];
  for (const t of tickets) {
    if (!columns[t.state]) columns[t.state] = [];
    columns[t.state].push(t);
  }
  for (const st of Object.keys(columns)) {
    columns[st].sort((a, b) => b.id.localeCompare(a.id));
  }
  const sprints = readDir(join(workspace, "sprints"), (n) => /^S-\d+/.test(n)).map((n) => {
    const p = join(workspace, "sprints", n, "README.md");
    const text = existsSync(p) ? readFileSync(p, "utf8") : "";
    return { id: n, title: titleOf(text, n) };
  });
  const team = readDir(join(root, "state", "workplaces"), (n) => n.endsWith(".json")).map((f) => {
    try {
      const j = JSON.parse(readFileSync(join(root, "state", "workplaces", f), "utf8"));
      return { slot: j.slot, title: j.title || "", animal: j.animal || "", status: j.status, model: j.model, board: j.board || "" };
    } catch {
      return null;
    }
  }).filter(Boolean).sort((a, b) => String(a.title).localeCompare(String(b.title)));
  const backlog = existsSync(join(root, "config", "backlog.json")) ? JSON.parse(readFileSync(join(root, "config", "backlog.json"), "utf8")) : { items: [] };
  const sprintsCfg = existsSync(join(root, "config", "sprints.json")) ? JSON.parse(readFileSync(join(root, "config", "sprints.json"), "utf8")) : { sprints: [] };
  const epics = existsSync(join(root, "config", "epics.json")) ? JSON.parse(readFileSync(join(root, "config", "epics.json"), "utf8")) : { epics: [] };
  return {
    workspace,
    tickets: columns,
    ticketCount: tickets.length,
    team,
    sprints,
    backlog: { count: (backlog.items || []).length, items: backlog.items || [] },
    sprintsCfg: sprintsCfg.sprints || [],
    epics: (epics.epics || []).length,
    generatedAt: new Date().toISOString(),
  };
}

function collectDocs({ root, workspace }) {
  const docs = [];
  const add = (abs, label, group) => {
    if (!existsSync(abs) || !statSync(abs).isFile()) return;
    const text = readFileSync(abs, "utf8");
    docs.push({ key: `${group}:${label}`, group, title: titleOf(text, label), path: relative(root, abs) });
  };
  const factoryDocs = [
    ["README.md", "README.md"],
    ["docs/PLAN.md", "docs/PLAN.md"],
    ["docs/BACKLOG.md", "docs/BACKLOG.md"],
    ["docs/SPRINTS.md", "docs/SPRINTS.md"],
    ["docs/REPRODUCIBILITY.md", "docs/REPRODUCIBILITY.md"],
    ["docs/research/backlog-sources.md", "docs/research/backlog-sources.md"],
    ["docs/research/change-requests.md", "docs/research/change-requests.md"],
    ["docs/research/ceremonies-refinement.md", "docs/research/ceremonies-refinement.md"],
    ["deploy/docmost/README.md", "deploy/docmost/README.md"],
    ["workspace-template/README.md", "workspace-template/README.md"],
  ];
  for (const [rel, label] of factoryDocs) add(join(root, rel), label, "Фабрика");
  for (const rel of ["team/protocol.md", "team/dor.md", "team/dod.md", "team/dor-dod.md", "README.md"]) {
    const abs = join(workspace, rel);
    if (existsSync(abs) && statSync(abs).isFile()) docs.push({ key: `ws:${rel}`, group: "Workspace", title: titleOf(readFileSync(abs, "utf8"), rel), path: rel });
  }
  for (const f of readDir(join(workspace, "team", "frames"), (n) => n.endsWith(".md")).sort()) {
    const rel = `team/frames/${f}`;
    const text = readFileSync(join(workspace, rel), "utf8");
    docs.push({ key: `ws:${rel}`, group: "Роли (фреймы)", title: `${f.replace(".md", "")} — ${titleOf(text, f)}`.slice(0, 90), path: rel });
  }
  for (const f of readDir(join(workspace, "docs"), (n) => n.endsWith(".md")).sort().slice(0, 60)) {
    const rel = `docs/${f}`;
    const text = readFileSync(join(workspace, rel), "utf8");
    docs.push({ key: `ws:${rel}`, group: "Документация проекта", title: titleOf(text, f), path: rel });
  }
  return docs;
}

function readDoc({ root, workspace, docs, key }) {
  const d = docs.find((x) => x.key === key);
  if (!d) return null;
  const base = d.key.startsWith("ws:") ? workspace : root;
  return { ...d, text: readFileSync(join(base, d.path), "utf8") };
}

function pageHtml() {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Flexale Factory — board & docs</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,Segoe UI,Arial;background:#0b1016;color:#dce7f3}
header{padding:12px 18px;border-bottom:1px solid #223042;display:flex;gap:16px;align-items:center;position:sticky;top:0;background:#0d141d;z-index:3}
h1{font-size:16px;margin:0;color:#9fd0ff}.tab{padding:6px 12px;border-radius:8px;cursor:pointer;border:1px solid #253a52;background:#121c28;color:#cfe2f5}.tab.on{background:#1b3a5c;border-color:#4aa3ff}
.wrap{padding:14px 18px}.cols{display:flex;gap:12px;overflow-x:auto;align-items:flex-start;padding-bottom:12px}
.col{min-width:240px;max-width:260px;background:#101a25;border:1px solid #1e2e40;border-radius:10px;padding:8px;max-height:calc(100vh - 150px);overflow:auto}
.col h3{margin:0 0 8px;font-size:13px;color:#9fd0ff;display:flex;justify-content:space-between}.card{background:#162334;border:1px solid #24374d;border-radius:8px;padding:8px;margin-bottom:8px}
.card .id{font-weight:700;color:#ffd479;font-size:12px}.card .t{font-size:13px;margin:3px 0}.card .m{font-size:11px;color:#8fa6bd}
.panel{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-top:14px}.box{background:#101a25;border:1px solid #1e2e40;border-radius:10px;padding:10px}
.side{display:grid;grid-template-columns:260px 1fr;gap:14px}.docs{background:#101a25;border:1px solid #1e2e40;border-radius:10px;padding:8px;max-height:calc(100vh - 110px);overflow:auto}
.docs h4{margin:10px 0 4px;font-size:12px;color:#9fd0ff}.docs a{display:block;padding:3px 6px;border-radius:5px;color:#cfe2f5;text-decoration:none;font-size:12px;cursor:pointer}.docs a:hover,.docs a.on{background:#1b3550}
.doc{background:#101a25;border:1px solid #1e2e40;border-radius:10px;padding:16px;max-height:calc(100vh - 110px);overflow:auto}
.doc pre{background:#0a1118;border:1px solid #223042;padding:8px;border-radius:6px;overflow:auto;font-size:12px}.doc code{background:#0a1118;padding:1px 4px;border-radius:4px}.doc table{border-collapse:collapse;margin:8px 0}.doc td,.doc th{border:1px solid #2a3e56;padding:4px 7px;font-size:12px}.doc a{color:#7cc4ff}.doc h1{font-size:20px;color:#dce7f3}.doc h2{font-size:16px;color:#9fd0ff;margin-top:18px}
.small{font-size:12px;color:#8fa6bd}.ticket-src{font-size:11px;color:#7c93ab}
</style></head><body>
<header><h1>Flexale Factory</h1><button class="tab on" id="tab-board">Доска тикетов</button><button class="tab" id="tab-docs">Документация</button><span class="small" id="meta"></span></header>
<div class="wrap" id="view-board"><div id="board"></div><div class="panel" id="panels"></div></div>
<div class="wrap" id="view-docs" style="display:none"><div class="side"><div class="docs" id="doclist"></div><div class="doc" id="docview"></div></div></div>
<script>
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function md(src){
  const lines=String(src||'').replace(/\\r/g,'').split('\\n');let out=[],i=0;
  const inline=s=>esc(s).replace(/\`([^\`]+)\`/g,'<code>$1</code>').replace(/\\*\\*([^*]+)\\*\\*/g,'<b>$1</b>').replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g,'<a href="$2" target="_blank">$1</a>');
  while(i<lines.length){const l=lines[i];
    if(l.startsWith('\`\`\`')){i++;let buf=[];while(i<lines.length&&!lines[i].startsWith('\`\`\`')){buf.push(lines[i++]);}i++;out.push('<pre>'+esc(buf.join('\\n'))+'</pre>');continue;}
    if(/^#{1,4} /.test(l)){const n=l.match(/^#+/)[0].length;out.push('<h'+n+'>'+inline(l.replace(/^#+\\s+/,''))+'</h'+n+'>');i++;continue;}
    if(/^\\s*[-*] /.test(l)){let buf=[];while(i<lines.length&&/^\\s*[-*] /.test(lines[i])){buf.push('<li>'+inline(lines[i].replace(/^\\s*[-*] /,''))+'</li>');i++;}out.push('<ul>'+buf.join('')+'</ul>');continue;}
    if(/^\\s*\\d+\\. /.test(l)){let buf=[];while(i<lines.length&&/^\\s*\\d+\\. /.test(lines[i])){buf.push('<li>'+inline(lines[i].replace(/^\\s*\\d+\\. /,''))+'</li>');i++;}out.push('<ol>'+buf.join('')+'</ol>');continue;}
    if(/^\\|/.test(l)&&i+1<lines.length&&/^\\|[\\s:|-]+\\|/.test(lines[i+1])){const rows=[];while(i<lines.length&&/^\\|/.test(lines[i])){rows.push(lines[i]);i++;}let html='<table>';rows.forEach((r,idx)=>{if(idx===1)return;const cells=r.trim().replace(/^\\||\\|$/g,'').split('|').map(c=>inline(c.trim()));html+='<tr>'+cells.map(c=>idx===0?'<th>'+c+'</th>':'<td>'+c+'</td>').join('')+'</tr>';});out.push(html+'</table>');continue;}
    if(l.trim()===''){i++;continue;}
    let buf=[];while(i<lines.length&&lines[i].trim()!==''&&!/^(#{1,4} |\\s*[-*] |\\s*\\d+\\. |\`\`\`|\\|)/.test(lines[i])){buf.push(lines[i]);i++;}out.push('<p>'+inline(buf.join(' '))+'</p>');
  }
  return out.join('\\n');
}
async function loadBoard(){
  const r=await fetch('/api/board');const d=await r.json();
  let cols=Object.entries(d.tickets).map(([st,items])=>'<div class="col"><h3><span>'+esc(st)+'</span><span>'+items.length+'</span></h3>'+items.map(t=>'<div class="card"><div class="id">'+esc(t.id)+' · '+esc(t.type)+'</div><div class="t">'+esc(t.title)+'</div><div class="m">'+esc(t.owner||'—')+(t.area?' / '+esc(t.area):'')+'</div><div class="ticket-src">'+esc(t.plan_ref||'')+'</div></div>').join('')+'</div>').join('');
  document.getElementById('board').innerHTML='<div class="cols">'+cols+'</div>';
  const team='<div class="box"><b>Команда (нанятые сессии)</b><br>'+(d.team.length?d.team.map(x=>esc(x.title||x.slot)+' — '+esc(x.status)+' ('+esc(x.model||'')+')').join('<br>'):'<span class="small">пока никто не нанят</span>')+'</div>';
  const meta='<div class="box"><b>Фабрика</b><br>тикетов: '+d.ticketCount+'<br>бэклог: '+d.backlog.count+'<br>эпиков: '+d.epics+'<br>спринтов: '+d.sprintsCfg.length+'<br>ретро-спринты: '+d.sprints.length+'</div>';
  const sprint='<div class="box"><b>Спринты</b><br>'+(d.sprints.slice(-5).map(s=>esc(s.id)+' — '+esc(s.title)).join('<br>')||'<span class="small">нет</span>')+'</div>';
  document.getElementById('panels').innerHTML=team+meta+sprint;
  document.getElementById('meta').textContent='обновлено '+new Date(d.generatedAt).toLocaleTimeString()+' · workspace: '+d.workspace;
}
async function loadDocs(){
  const r=await fetch('/api/docs');const docs=await r.json();const by={};
  for(const d of docs){(by[d.group]=by[d.group]||[]).push(d);}
  const el=document.getElementById('doclist');el.innerHTML='';let first=null;
  for(const [g,arr] of Object.entries(by)){const h=document.createElement('h4');h.textContent=g;el.appendChild(h);for(const d of arr){const a=document.createElement('a');a.textContent=d.title;a.dataset.key=d.key;a.onclick=()=>openDoc(d.key,a);el.appendChild(a);if(!first)first=a;}}
  if(first) first.click();
}
async function openDoc(key,a){
  document.querySelectorAll('#doclist a').forEach(x=>x.classList.toggle('on',x===a));
  const r=await fetch('/api/doc?key='+encodeURIComponent(key));const d=await r.json();
  document.getElementById('docview').innerHTML='<div class="small">'+esc(d.path)+'</div>'+md(d.text);
}
document.getElementById('tab-board').onclick=()=>{document.getElementById('view-board').style.display='';document.getElementById('view-docs').style.display='none';document.getElementById('tab-board').classList.add('on');document.getElementById('tab-docs').classList.remove('on');};
document.getElementById('tab-docs').onclick=()=>{document.getElementById('view-docs').style.display='';document.getElementById('view-board').style.display='none';document.getElementById('tab-docs').classList.add('on');document.getElementById('tab-board').classList.remove('on');if(!document.getElementById('doclist').children.length)loadDocs();};
loadBoard();setInterval(loadBoard,5000);
</script></body></html>`;
}

export function startBoardServer({ root, workspace, port = 4320, host = "127.0.0.1" }) {
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const json = (obj, code = 200) => {
        res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(obj));
      };
      if (url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(pageHtml());
      }
      if (url.pathname === "/api/board") return json(loadBoard({ root, workspace }));
      if (url.pathname === "/api/docs") return json(collectDocs({ root, workspace }));
      if (url.pathname === "/api/doc") {
        const docs = collectDocs({ root, workspace });
        const d = readDoc({ root, workspace, docs, key: url.searchParams.get("key") || "" });
        if (!d) return json({ error: "doc not found" }, 404);
        return json(d);
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
  server.listen(port, host);
  return server;
}
