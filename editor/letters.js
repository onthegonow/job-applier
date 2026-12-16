'use strict';
(()=>{
  const el=id=>document.getElementById(id);
  const panel=el('letter-panel'),select=el('opportunity'),region=el('region');
  const paper=el('letter-paper'),input=el('body-copy'),image=el('pdf-image'),status=el('letter-status');
  const error=message=>{el('letter-error').hidden=!message; el('letter-error').textContent=message||''};
  let jobs=[], id, draft, timer, saving, busy=false, preview=false;
  const dirty=()=>!!draft && input.value!==draft.text;
  function state(text,kind='ok'){
    status.textContent=text;status.dataset.status=kind;
  }
  function controls(){
    select.disabled=region.disabled=busy;
    input.readOnly=busy;
    el('export-letter').disabled=busy||!draft||draft.stale;
    el('regenerate').disabled=el('view-pdf').disabled=busy||!draft;
    el('write').disabled=busy||!draft;
  }
  async function request(action,key,body={}){
    const res=action==='list'?await fetch('/letters'):await fetch('/letters/'+key+'/'+action,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive:action==='save'});
    if(!res.ok)throw Error((await res.json()).error||'Cannot open this letter.');
    return ['preview','export'].includes(action)?res.blob():res.json();
  }
  function fit(){
    if(!draft||paper.hidden||panel.hidden)return;
    const scroller=paper.parentElement, top=scroller.scrollTop;
    input.style.height='auto';
    input.style.height=input.scrollHeight+5+'px';
    scroller.scrollTop=top;
    el('words').textContent=(input.value.match(/\S+/g)||[]).length+' words';
  }
  function mode(view){
    preview=view;
    image.hidden=!view;
    paper.hidden=!draft||view;
    el('write').setAttribute('aria-pressed',String(!view));
    el('view-pdf').setAttribute('aria-pressed',String(view));
    if(!view&&image.src){URL.revokeObjectURL(image.src);image.removeAttribute('src')}
    paper.parentElement.scrollTop=0;fit();
  }
  function paint(data){
    draft=data;
    input.value=data?.text||'';
    el('choose-region').hidden=!!draft;
    el('archive-date').textContent=data?'LinkedIn · Saved '+data.saved:'Saved HTML';
    el('sources').textContent=data?data.region+' résumé  ·  LinkedIn profile checked '+data.checked+'  ·  Edits save locally. Export creates a separate PDF.':'';
    if(data){
      region.value=data.region;
      el('applicant').textContent=data.contact.name;
      el('details').textContent=data.contact.email+'\n'+data.contact.website;
      el('subject').textContent=data.title+' · '+data.company;
      el('letter-date').textContent=new Date(data.date+'T12:00:00').toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric'});
      if(data.stale)error('Sources changed since drafting. Preserve any edits before regenerating.');
      state('Saved on this Mac');
    }else state('Choose a region','busy');
    mode(false);
  }
  async function flush(){
    clearTimeout(timer);
    if(saving)await saving;
    while(dirty()){
      state('Saving…','busy');
      saving=request('save',id,{version:draft.version,text:input.value}).then(data=>{draft=data});
      try{await saving}finally{saving=null}
    }
    if(draft)state('Saved on this Mac');
  }
  function fail(e){
    state('Check draft','error');error(e.message||'Cannot save. Reconnect to the local editor.');
    if(id)select.value=id;
    if(draft)region.value=draft.region;
  }
  async function run(task){
    if(busy)return;
    busy=true;controls();error('');
    try{await flush();await task()}
    catch(e){fail(e)}
    finally{busy=false;controls()}
  }
  async function open(key){
    const job=jobs.find(j=>j.id===key);
    if(!job)throw Error('This job is missing from the archive.');
    state('Opening…','busy');
    const data=job.region?await request('open',key,{region:job.region}):null;
    id=key;select.value=key;region.value=job.region;
    el('job-html').src='/letters/'+id+'/archive';
    paint(data);
    localStorage.setItem('letter-job',id);
    if(!panel.hidden)history.replaceState(null,'','#letters/'+id);
  }
  function regenerate(){
    const next=region.value;
    if(!next){region.value=draft?.region||'';return}
    if(draft&&!confirm('Replace this letter with a fresh '+next+' draft? The current text will be backed up in local history.')){
      region.value=draft.region;return;
    }
    run(async()=>{
      const data=await request(draft?'generate':'open',id,{region:next,version:draft?.version});
      jobs.find(j=>j.id===id).region=data.region;
      paint(data);
    });
  }
  input.addEventListener('input',()=>{
    fit();state('Saving…','busy');
    clearTimeout(timer);
    timer=setTimeout(()=>flush().catch(fail),450);
  });
  input.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){
      e.preventDefault();flush().catch(fail);
    }
  });
  window.addEventListener('beforeunload',event=>{
    if(dirty()){flush().catch(fail);event.preventDefault();event.returnValue=''}
  });
  new ResizeObserver(fit).observe(paper.parentElement);
  select.onchange=()=>{const key=select.value;run(()=>open(key))};
  region.onchange=el('regenerate').onclick=regenerate;
  el('write').onclick=()=>{mode(false);input.focus({preventScroll:true})};
  el('view-pdf').onclick=()=>run(async()=>{
    if(preview)return;
    state('Rendering…','busy');
    const blob=await request('preview',id,{version:draft.version});
    image.src=URL.createObjectURL(blob);mode(true);state('PDF preview');
  });
  el('export-letter').onclick=()=>run(async()=>{
    state('Exporting…','busy');
    const blob=await request('export',id,{version:draft.version});
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);
    link.download=[draft.contact.name,draft.company,'Cover Letter'].join('-').replace(/[^a-z0-9]+/gi,'-')+'.pdf';
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    state('PDF exported');
  });
  function route(){
    const letters=location.hash.split('/')[0]==='#letters';
    panel.hidden=!letters;
    el('resume-panel').hidden=letters;
    el('resume-tab').removeAttribute('aria-current');
    el('letter-tab').removeAttribute('aria-current');
    el(letters?'letter-tab':'resume-tab').setAttribute('aria-current','page');
    document.title=letters?'Job Applier · Cover letters':'Résumé editor · Compare drafts';
    if(!letters){if(dirty())flush().catch(fail);return}
    run(async()=>{
      jobs=await request('list');
      if(!jobs.length)throw Error('No archived jobs yet.');
      select.replaceChildren(...jobs.map(j=>new Option([j.company,j.title,j.market].filter(Boolean).join(' · '),j.id)));
      const key=location.hash.split('/')[1]||localStorage.getItem('letter-job');
      await open(key&&jobs.some(j=>j.id===key)?key:(jobs.find(j=>j.drafted)||jobs[0]).id);
    });
  }
  window.addEventListener('hashchange',route);
  route();
})();
