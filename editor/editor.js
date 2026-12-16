'use strict';
const $=s=>document.querySelector(s), all=s=>document.querySelectorAll(s);
const names={original:'A · US original',us:'US v2',eu:'B · EU draft'};
const drafts={}, messages={}, overflow={};
let selection={left:'original',right:'us',mode:'both'}, activeId, storing=Promise.resolve();
function showStatus(id,text,state='ok'){
  messages[id]={text,state};
  const items=Object.entries(messages);
  const issue=items.find(([,m])=>m.state==='error')||items.find(([,m])=>m.state==='busy');
  $('#status').textContent=issue?((names[issue[0]]||'Comparison')+' · '+issue[1].text):'Saved on this Mac';
  $('#status').dataset.status=issue?issue[1].state:'ok';
  $('#retry').hidden=!(issue&&issue[1].state==='error'&&!issue[1].text.includes('Resolve'));
}
function remember(){
  const body=JSON.stringify(selection);
  showStatus('preferences','Saving…','busy');
  storing=storing.then(async()=>{
    try{
      const res=await fetch('/comparison',{method:'POST',headers:{'Content-Type':'application/json'},body,keepalive:true});
      if(!res.ok)throw Error();
      if(body===JSON.stringify(selection))showStatus('preferences','Saved');
    }catch{showStatus('preferences','View not saved','error')}
  });
}
function buttons(){
  const d=drafts[activeId];
  for(const [key,back] of [['undo',true],['redo',false]]){
    const button=$('#'+key);
    button.disabled=!d?.canTravel(back);
    button.title=d?key+' · '+names[activeId]:'Select an editable draft';
  }
}
function checkFit(){
  const wide=Object.keys(overflow).filter(id=>overflow[id]&&!$('#'+id).hidden);
  $('#warning').hidden=!wide.length;
  $('#warning').textContent=wide.map(id=>names[id]).join(', ')+' extends beyond the page. Shorten it before exporting.';
}
function layout(){
  const {left,right,mode}=selection;
  all('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));
  all('.row').forEach(r=>r.classList.toggle('solo',mode!=='both'));
  $('#swap').hidden=mode!=='both';
  for(const side of ['left','right']){
    const id=selection[side], picker=$('#'+side);
    picker.hidden=mode!=='both'&&mode!==side;
    picker.dataset.current=id;picker.querySelector('select').value=id;
    picker.querySelector('span').textContent=id==='original'?'Read only':'Click to edit';
  }
  for(const id of Object.keys(names)){
    const sheet=$('#'+id);
    sheet.hidden=!((left===id&&mode!=='right')||(right===id&&mode!=='left'));
    sheet.style.order=id===left?0:1;
    drafts[id]?.fit();
  }
  if(!activeId||$('#'+activeId).hidden)activeId=[right,left].find(id=>drafts[id]&&!$('#'+id).hidden);
  buttons();checkFit();
}
function choose(side,id){
  const opposite=side==='left'?'right':'left';
  if(selection[opposite]===id)selection[opposite]=selection[side];
  selection[side]=id;
  if(drafts[id])activeId=id;
  layout();remember();
}
function setupControls(){
  for(const side of ['left','right']){
    const sel=$('#'+side+' select');
    for(const [id,title] of Object.entries(names))sel.add(new Option(title,id));
    sel.onchange=()=>choose(side,sel.value);
  }
  $('#swap').onclick=()=>choose('left',selection.right);
  all('[data-mode]').forEach(b=>b.onclick=()=>{
    selection.mode=b.dataset.mode;layout();remember();
  });
  $('#jump').onchange=e=>{
    const i=e.target.selectedIndex-1;e.target.selectedIndex=0;
    if(i<0)return;
    const offsets=Object.keys(names).filter(id=>!$('#'+id).hidden).map(id=>
      id==='original'?[0,128,274,411,590,666,788,930,1147][i]*$('#original').clientHeight/1250:drafts[id].offset(i));
    const top=window.scrollY+$('#content').getBoundingClientRect().top+Math.min(...offsets)-$('.tools').offsetHeight-8;
    window.scrollTo({top:i===0?0:top,behavior:'smooth'});
  };
  $('#undo').onclick=()=>drafts[activeId]?.travel(true);
  $('#redo').onclick=()=>drafts[activeId]?.travel(false);
  window.addEventListener('keydown',e=>{if(!$('#resume-panel').hidden)drafts[activeId]?.keys(e)});
  $('#retry').onclick=()=>{
    if(messages.preferences?.state==='error')remember();
    for(const d of Object.values(drafts))d.retry();
  };
}
function createDraft(key){
  const paper=$('#'+key), frame=paper.querySelector('iframe');
  const status=(text,state)=>showStatus(key,text,state);
  const conflict=document.createElement('div');
  conflict.className='conflict';conflict.hidden=true;
  conflict.textContent=names[key]+' has another edit to the same text. ';
  const theirs=document.createElement('button'), mine=document.createElement('button');
  theirs.textContent='Use saved text';mine.textContent='Keep my text';
  conflict.append(theirs,mine);$('#messages').append(conflict);
  let doc, fields={}, version, ready=false, busy=false, awaiting=null, clock, composing=false;
  let scale=1,lastEdit=0;
  const edits=new Map(),undo=[],redo=[],nodes={};
  function fit(){
    if(!ready||paper.hidden)return;
    scale=paper.clientWidth/816;
    const page=doc.querySelector('.page');
    const end=page.lastElementChild.getBoundingClientRect().bottom;
    const wide=[...doc.querySelectorAll('li,.heading,.details,.links,article,header,section,p')].some(e=>e.scrollWidth>e.clientWidth+1);
    const header=doc.querySelector('header');
    overflow[key]=wide||header.scrollHeight>header.clientHeight+1||end>1050;
    const h=Math.ceil(Math.max(1056,end+8));
    frame.style.height=h+'px';frame.style.transform='scale('+scale+')';paper.style.height=(h*scale)+'px';
    checkFit();
  }
  function offset(i){
    const targets=doc?.querySelectorAll('header,.page>p,article,.page>section:last-child');
    return (targets?.[i]?.getBoundingClientRect().top||0)*scale;
  }
  function change(id,old,value,log=true){
    if(old===value)return;
    if(log){
      const time=Date.now(),prev=undo.at(-1);
      if(prev&&prev.id===id&&prev.after===old&&time-lastEdit<1000)prev.after=value;
      else undo.push({id,before:old,after:value});
      lastEdit=time;redo.length=0;
    }
    if(!edits.has(id))edits.set(id,fields[id]);
    fields[id]=value;
    if(!awaiting){status('Saving…','busy');clearTimeout(clock);clock=setTimeout(save,400)}
    buttons();fit();
  }
  function travel(back){
    const step=(back?undo:redo).pop();if(!step)return;
    const value=back?step.before:step.after;
    lastEdit=0;nodes[step.id].textContent=value;
    (back?redo:undo).push(step);change(step.id,fields[step.id],value,false);
    if(nodes[step.id].getBoundingClientRect().top*scale+paper.getBoundingClientRect().top<$('.tools').offsetHeight)window.scrollBy(0,nodes[step.id].getBoundingClientRect().top*scale+paper.getBoundingClientRect().top-$('.tools').offsetHeight-20);
    buttons();
  }
  function keys(e){
    if(!(e.ctrlKey||e.metaKey))return;
    if(e.key.toLowerCase()==='z'){e.preventDefault();travel(!e.shiftKey)}
    if(e.key.toLowerCase()==='s'){e.preventDefault();save()}
  }

  function applyRemote(data){
    let updated=false;
    for(const [id,text] of Object.entries(data.fields)){
      if(edits.has(id)||fields[id]===text)continue;
      fields[id]=text;nodes[id].textContent=text;updated=true;
      for(const stack of [undo,redo])for(let i=stack.length-1;i>=0;i--)if(stack[i].id===id)stack.splice(i,1);
    }
    version=data.version;
    if(updated){buttons();fit()}
  }
  async function save(){
    if(!ready||busy||awaiting||composing||!edits.size)return;
    busy=true;
    const changes=Object.fromEntries([...edits].map(([id,old])=>[id,[old,fields[id]]]));
    try{
      const res=await fetch('/'+key+'/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(changes),keepalive:true});
      const result=await res.json();
      if(res.status===409){
        awaiting=result;conflict.hidden=false;status('Resolve edits to save','error');return;
      }
      if(!res.ok)throw Error();
      for(const [id,[,sent]] of Object.entries(changes)){
        if(sent===fields[id])edits.delete(id);else edits.set(id,sent);
      }
      applyRemote(result);
      if(!edits.size)status('Saved on this Mac');
      else setTimeout(save,50);
    }catch{status('Changes not saved','error')}
    finally{busy=false}
  }
  function resolve(useMine){
    for(const id of awaiting.conflicts){
      if(useMine)edits.set(id,awaiting.fields[id]);else edits.delete(id);
    }
    applyRemote(awaiting);awaiting=null;conflict.hidden=true;
    if(edits.size)save();else status('Saved on this Mac');
  }
  mine.onclick=()=>resolve(true);theirs.onclick=()=>resolve(false);

  async function poll(){
    if(!ready||document.hidden||busy||awaiting||composing||edits.size)return;
    try{
      const res=await fetch('/'+key+'/state');
      if(!res.ok)throw Error();
      const data=await res.json();
      if(busy||edits.size||awaiting||composing)return;
      if(data.version!==version){applyRemote(data);status('Updated from disk')}
      else if(messages[key]?.state==='error')status('Saved on this Mac');
    }catch{if(!edits.size)status('Editor disconnected','error')}
  }
  window.addEventListener('beforeunload',event=>{
    if(edits.size){save();event.preventDefault();event.returnValue=''}
  });
  document.addEventListener('visibilitychange',()=>document.hidden?save():poll());
  frame.onload=async()=>{
    try{
      doc=frame.contentDocument;
      const style=doc.createElement('style');
      style.textContent='html,body{overflow:hidden} [data-field]{cursor:text;border-radius:2px;box-decoration-break:clone;-webkit-box-decoration-break:clone} [data-field]:hover{background:#e2eee9;outline:1px solid #88b8a6} [data-field]:focus{background:#fff3dc;outline:1px solid #b87132} [data-field]:empty:after{content:"＋";color:#92572c} ::selection{background:#b4d6ca} a:hover{text-decoration:none}';
      doc.head.append(style);
      const res=await fetch('/'+key+'/state');
      if(!res.ok)throw Error();
      const data=await res.json();
      fields=data.fields;version=data.version;
      doc.addEventListener('keydown',keys);
      doc.addEventListener('click',e=>{if(e.target.closest('a'))e.preventDefault()});
      doc.addEventListener('drop',e=>e.preventDefault());
      for(const el of doc.querySelectorAll('[data-field]')){
        const id=el.dataset.field;
        nodes[id]=el;el.textContent=fields[id];
        el.setAttribute('contenteditable','plaintext-only');
        el.spellcheck=false;el.setAttribute('role','textbox');
        el.oncompositionstart=()=>{composing=true};
        el.oncompositionend=()=>{composing=false;save()};
        el.onfocus=()=>{activeId=key;buttons()};
        el.onblur=()=>{lastEdit=0;save()};
        el.onkeydown=e=>{
          if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();el.blur()}
          if(e.key==='Escape'){e.preventDefault();el.blur()}
        };
        el.oninput=()=>{
        activeId=key;
          let value=el.textContent;
          if(el.querySelector('br,div'))value=el.innerText.replace(/\n$/,'');
          change(id,fields[id],value);
        };
      }
      await doc.fonts.ready;
      ready=true;fit();status('Saved on this Mac');

    }catch{status('Could not open draft','error')}
  };
  new ResizeObserver(fit).observe(paper);
  setInterval(poll,2600);
  function open(){
    status('Opening…','busy');
    frame.src='/'+key+'/draft';
  }
  open();
  return {fit,offset,travel,keys,canTravel:back=>(back?undo:redo).length>0,
    retry:()=>!ready?open():edits.size?save():poll()};
}

async function start(){
  try{
    const res=await fetch('/comparison');
    if(!res.ok)throw Error();
    selection=await res.json();
  }catch{showStatus('preferences','Could not load view','error')}
  setupControls();
  drafts.eu=createDraft('eu');drafts.us=createDraft('us');
  layout();
}
start();
