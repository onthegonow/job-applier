// Local résumé editor. Draft text and view settings are saved separately.
import {execFile} from 'node:child_process';
import {homedir} from 'node:os';
import {createServer} from 'node:http';
import fs from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomUUID} from 'node:crypto';
process.umask(0o077);
const here=dirname(fileURLToPath(import.meta.url));
const root=resolve(here,'..');
const base=resolve(root,process.env.EDITOR_DATA || 'local/cv-editor');
const output=resolve(root,process.env.EDITOR_OUTPUT || 'outputs/job-applier');

const read=f=>fs.readFileSync(f,'utf8');
const put=(file,data)=>{
  const tmp=file+'.'+randomUUID()+'.tmp';
  fs.writeFileSync(tmp,data,{mode:0o600});
  fs.renameSync(tmp,file);
};
const digest=s=>createHash('sha256').update(s).digest('hex');
function openDraft(folder,subdirectory,filename){
  const saved=resolve(folder,'draft.json');
  const original=JSON.parse(read(resolve(folder,'start.json')));
  const template=read(resolve(folder,'template.html'));
  const directory=resolve(output,'drafts',subdirectory);
  fs.mkdirSync(directory,{recursive:true});
  const target=resolve(directory,filename);
  const escape=t=>t.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  function render(fields){
    return template.replace(/(<span data-field="(t\d+)">)<\/span>/g,
      (_,start,id)=>start+escape(fields[id])+'</span>').replace(/<a href="([^"]*)">(<span data-field="(t\d+)">)/g,(_,href,tag,id)=>{
        const text=fields[id].trim();
        let url='';
        if(href.startsWith('tel:'))url='tel:'+text.replace(/[^+\d]/g,'');
        else if(href.startsWith('mailto:'))url='mailto:'+text;
        else if(text)url='https://'+text.replace(/^https?:\/\//i,'');
        return '<a'+(url?' href="'+escape(url)+'"':'')+'>'+tag;
      });
  }
  fs.mkdirSync(resolve(folder,'history'),{recursive:true});
  if(!fs.existsSync(saved))put(saved,JSON.stringify(original,null,2));
  function state(){
    const raw=read(saved);
    return {version:digest(raw),fields:JSON.parse(raw)};
  }
  function save(changes){
    const current=state();
    if(!changes||typeof changes!=='object'||Array.isArray(changes))throw Error();
    const conflicts=[];
    for(const [id,pair] of Object.entries(changes)){
      if(!Object.hasOwn(original,id)||!Array.isArray(pair)||pair.length!==2||
         pair.some(v=>typeof v!=='string'||v.length>4000||v.includes('\0')))throw Error();
      if(current.fields[id]!==pair[0]&&current.fields[id]!==pair[1])conflicts.push(id);
    }
    if(conflicts.length)return {...current,conflicts};
    for(const [id,[,value]] of Object.entries(changes))current.fields[id]=value;
    const next=JSON.stringify(current.fields,null,2);
    if(digest(next)!==current.version){
      put(resolve(folder,'history',Date.now()+'-'+current.version.slice(0,12)+'.json'),read(saved));
      put(saved,next);
    }
    put(target,render(current.fields));
    return state();
  }
  function refresh(){
    const content=render(state().fields);
    if(!fs.existsSync(target)||read(target)!==content)put(target,content);
  }
  return {state,save,refresh,html:()=>render(state().fields)};
}
const drafts={
  eu:openDraft(base,'Version-B','Benjamin-Pollack-EU.html'),
  us:openDraft(resolve(base,'us-v2'),'US-v2','Benjamin-Pollack-US-v2.html')
};
function refreshAll(){for(const draft of Object.values(drafts))draft.refresh()}
if(process.argv[2]==='--render'){
  refreshAll();
  process.exit(0);
}
const prefs=resolve(base,'comparison.json');
function valid(p){
  const names=['original','eu','us'];
  return p && names.includes(p.left) && names.includes(p.right) &&
    p.left!==p.right && ['both','left','right'].includes(p.mode);
}
function comparison(){
  if(fs.existsSync(prefs)){
    const p=JSON.parse(read(prefs));
    if(valid(p))return p;
  }
  return {left:'original',right:'us',mode:'both'};
}
const port=Number(process.env.EDITOR_PORT||47861);
const host='127.0.0.1:'+port, origin='http://'+host;
const python=process.env.LETTER_PYTHON||resolve(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3');
function letter(action,id,input,send,json){
  const child=execFile(python,[resolve(root,'cover_letter.py'),action,id],
    {cwd:root,timeout:20000,maxBuffer:16000000,encoding:'buffer'},(error,data,err)=>{
      if(error){
        const reason=err?.toString().trim();
        return json({error:reason&&!reason.includes('\n')?reason:'Check the local letter profile and Python runtime.'},400);
      }
      const types={preview:'image/png',export:'application/pdf',archive:'text/html; charset=utf-8'};
      send(200,types[action]||'application/json',data);
    });
  child.stdin.on('error',()=>{});
  child.stdin.end(input);
}
const server=createServer(async(req,res)=>{
  const send=(code,type,data)=>{
    res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':res.getHeader('Content-Security-Policy')||"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self'; font-src data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; form-action 'none'; base-uri 'none'"});
    res.end(data);
  };
  const json=(data,status=200)=>send(status,'application/json',JSON.stringify(data));
  if(req.headers.host!==host||req.headers.origin&&req.headers.origin!==origin)return json({},403);
  const path=req.url.split('?')[0];
  const scoped=path.match(/^\/(us|eu)(\/(?:state|edit|draft))$/);
  const draft=scoped?drafts[scoped[1]]:drafts.eu;
  const route=scoped?scoped[2]:path;
  try{
    if(req.method==='GET'){
      if(route==='/')return send(200,'text/html; charset=utf-8',read(resolve(here,'index.template')));
      if(route==='/coverage.js')return send(200,'text/javascript; charset=utf-8',read(resolve(here,'coverage.js')));
      if(route==='/letters.js')return send(200,'text/javascript; charset=utf-8',read(resolve(here,'letters.js')));
      if(route==='/letters.css')return send(200,'text/css',read(resolve(here,'letters.css')));
      if(route==='/letters')return letter('list','','',send,json);
      const archive=route.match(/^\/letters\/(\d+)\/archive$/);
      if(archive){
        res.setHeader('Content-Security-Policy',"sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'");
        return letter('archive',archive[1],'',send,json);
      }
      if(route==='/editor.js')return send(200,'text/javascript; charset=utf-8',read(resolve(here,'editor.js')));
      if(route==='/original.png')return send(200,'image/png',fs.readFileSync(resolve(base,'original.png')));
      if(route==='/draft')return send(200,'text/html; charset=utf-8',draft.html());
      if(route==='/comparison')return json(comparison());
      if(route==='/state')return json(draft.state());
      if(route==='/favicon.ico')return send(204,'image/png','');
    }
    const task=route.match(/^\/letters\/(\d+)\/(open|generate|save|preview|export)$/);
    if((task||route==='/edit'||route==='/comparison')&&req.method==='POST'){
      if(req.headers.origin!==origin||req.headers['content-type']!=='application/json')return json({},403);
      let body='';
      req.setEncoding('utf8');
      for await(const part of req){body+=part;if(body.length>300000)return json({},413);}
      const payload=JSON.parse(body);
      if(task)return letter(task[2],task[1],body,send,json);
      if(route==='/comparison'){
        if(!valid(payload))return json({},400);
        const {left,right,mode}=payload;
        put(prefs,JSON.stringify({left,right,mode}));
        return json({left,right,mode});
      }
      const result=draft.save(payload);
      return json(result,result.conflicts?409:200);
    }
    return json({},404);
  }catch{return json({error:'Unable to read or save draft'},400);}
});
server.listen(port,'127.0.0.1',()=>{
  refreshAll();
  console.log(origin+'/');
});
