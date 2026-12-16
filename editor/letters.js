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
    el('write').disabled=el('cite').disabled=busy||!draft;
  }
  async function request(action,key,body={}){
    const res=action==='list'?await fetch('/letters'):await fetch('/letters/'+key+'/'+action,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive:action==='save'});
    if(!res.ok)throw Error((await res.json()).error||'Cannot open this letter.');
    return ['preview','export'].includes(action)?res.blob():res.json();
  }
  function fit(){
    if(!draft||panel.hidden)return;
    el('words').textContent=(input.value.match(/\S+/g)||[]).length+' words';
    if(paper.hidden||input.hidden)return;
    const scroller=paper.parentElement, top=scroller.scrollTop;
    input.style.height='auto';
    input.style.height=input.scrollHeight+5+'px';
    scroller.scrollTop=top;
  }
  // Archive anchors live only in the sandboxed display document.
  const frame=el('job-html'), cited=el('cited-copy'), coverage=el('coverage');
  const focus=el('focus-req'), list=el('requirements'), review=el('review-all');
  let requirements=[], rows=[], active=0, manual={}, citationView=true, archiveKey='';
  const levels={covered:'Demonstrated',partial:'Partial',missing:'Missing'};
  function node(tag,text,cls){
    const n=document.createElement(tag);
    if(text!=null)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  }
  function button(label,fn,cls){
    const b=node('button',label,cls);
    b.onclick=fn;
    return b;
  }
  function readArchive(){
    if(!id||!frame.contentDocument||frame.contentDocument.location.pathname!=='/letters/'+id+'/archive')return;
    const doc=frame.contentDocument, article=doc.querySelector('article');
    requirements=article?LetterCoverage.extract(LetterCoverage.collect(article)):[];
    const style=doc.createElement('style');
    style.textContent='.req-highlight{background:#ffedab;color:#162e24;box-decoration-break:clone;-webkit-box-decoration-break:clone} .req-highlight:first-child{scroll-margin:20px}';
    doc.head.append(style);
    for(const item of requirements){
      item.marks=item.nodes.map(n=>{
        const mark=doc.createElement('span');
        n.replaceWith(mark);mark.append(n);
        return mark;
      });
      item.marks[0].id='requirement-'+item.number;
    }
    archiveKey='coverage-v1-'+id+'-'+(doc.querySelector('header small:last-child')?.textContent.trim()||'');
    try{manual=JSON.parse(localStorage.getItem(archiveKey)||'{}')}catch{manual={}}
    updateCoverage();
  }
  frame.addEventListener('load',readArchive);
  function closeList(){
    list.hidden=true;review.setAttribute('aria-expanded','false');
    review.textContent='Review all ▾';coverage.scrollTop=0;
  }
  function clearFocus(){
    active=0;
    for(const item of requirements)for(const m of item.marks)m.classList.remove('req-highlight');
    focus.hidden=true;
  }
  function showSource(number,anchor){
    const row=rows.find(r=>r.number===number);
    if(!row)return;
    clearFocus();closeList();active=number;
    if(!citationView||preview)mode('cite');
    renderSummary();renderCitations();showDetails(row);
    for(const m of row.marks)m.classList.add('req-highlight');
    const doc=frame.contentDocument;
    if(!doc||!row.marks[0].isConnected){error('Reopen the saved job to view this citation.');return}
    doc.scrollingElement.scrollTop+=row.marks[0].getBoundingClientRect().top-frame.clientHeight*.25;
    const hit=(anchor!=null&&cited.querySelector('[data-offset="'+anchor+'"]'))||cited.querySelector('.matched');
    if(hit){
      const pane=paper.parentElement;
      pane.scrollTop+=hit.getBoundingClientRect().top-pane.getBoundingClientRect().top-32;
    }
  }
  function showDetails(row){
    focus.hidden=false;focus.replaceChildren();focus.dataset.level=row.status;
    const head=node('div',null,'req-heading');
    head.append(node('strong',(row.group==='core'?'Core':'Preferred')+' ['+row.number+']'),
      node('span',levels[row.status],'req-status'),
      button('Close',()=>{clearFocus();renderSummary();renderCitations()},'plain-button'));
    focus.append(head,node('p',row.text,'req-quote'), node('p',row.reason));
    const tools=node('div',null,'req-tools');
    if(!citationView&&!preview){
      const assign=(status)=>{
        const quote=input.value.slice(input.selectionStart,input.selectionEnd).trim();
        if(status!=='missing'&&!quote){error('Select the passage in your letter that demonstrates this requirement.');return}
        const from=input.selectionStart;
        const paragraph=input.value.slice(input.value.lastIndexOf('\n',from-1)+1).split('\n')[0];
        manual[row.text]={status,quote:status==='missing'?'':quote,context:status==='missing'?null:paragraph};
        saveJudgment(row.number);
      };
      tools.append(button('Use selection as evidence',()=>assign('covered')),
        button('Mark selection partial',()=>assign('partial')),button('Mark missing',()=>assign('missing')));
    }else{
      tools.append(button('Edit evidence',()=>{mode('edit');showDetails(row);input.focus({preventScroll:true});
        if(row.refs.length){
          const ref=row.refs[0];input.setSelectionRange(ref.start,ref.end);
          const copy=node('div',input.value.slice(0,ref.start));
          const css=getComputedStyle(input);
          Object.assign(copy.style,{whiteSpace:'pre-wrap',font:css.font,width:css.width,position:'absolute',visibility:'hidden',overflowWrap:'break-word'});
          paper.append(copy);
          paper.parentElement.scrollTop=input.getBoundingClientRect().top-paper.parentElement.getBoundingClientRect().top+copy.offsetHeight-36;
          copy.remove();
        }else input.setSelectionRange(0,0);
      }));
    }
    if(manual[row.text])tools.append(button('Reset to estimate',()=>{delete manual[row.text];saveJudgment(row.number)}));
    focus.append(tools);
  }
  function saveJudgment(number){
    try{localStorage.setItem(archiveKey,JSON.stringify(manual));error('')}
    catch{error('This browser could not save your evidence selection.')}
    updateCoverage();showSource(number);
  }
  function renderCitations(){
    if(!citationView||preview||!draft)return;
    const text=input.value;
    cited.replaceChildren();
    // Segment at both ends of each quote so overlapping citations never duplicate text.
    const refs=rows.flatMap(r=>r.refs.map(ref=>({...ref,row:r})));
    const stops=[...new Set([0,text.length,...refs.flatMap(r=>[r.start,r.end])])].sort((a,b)=>a-b);
    for(let i=1;i<stops.length;i++){
      const from=stops[i-1],to=stops[i];
      const marked=refs.some(r=>r.row.number===active&&r.start<=from&&r.end>=to);
      const span=node('span',text.slice(from,to),marked?'matched':'');
      span.dataset.offset=String(from);
      cited.append(span);
      for(const {row,start} of refs.filter(r=>r.end===to)){
        const link=button('['+row.number+']',()=>showSource(row.number,start),'source-link');
        link.title=levels[row.status]+' · '+row.text;
        link.setAttribute('aria-label','View requirement '+row.number+' · '+link.title);
        link.setAttribute('aria-pressed',String(row.number===active));
        link.dataset.level=row.status;
        cited.append(link);
      }
    }
  }
  function renderSummary(){
    coverage.hidden=!draft;
    if(!draft)return;
    const primary=rows.filter(r=>r.group==='core'),optional=rows.filter(r=>r.group==='preferred');
    const count=(arr,status='covered')=>arr.filter(r=>r.status===status).length;
    el('score').title='Estimated from the letter alone. Review all to verify each match.';
    el('score').textContent=primary.length?count(primary)+' of '+primary.length+' core requirements demonstrated':
      (rows.length?'No core requirements identified':'No clear qualification list found');
    const track=el('score-track'),key=el('score-key');
    track.replaceChildren();key.replaceChildren();
    review.hidden=!rows.length;
    for(const r of primary){
      const b=button('',()=>showSource(r.number));
      b.dataset.level=r.status;b.title='['+r.number+'] '+levels[r.status]+' · '+r.text;
      b.setAttribute('aria-label',b.title);
      if(r.number===active)b.setAttribute('aria-current','true');
      track.append(b);
    }
    for(const level of ['covered','partial','missing']){
      if(!primary.length)break;
      const tag=node('span',count(primary,level)+' '+levels[level].toLowerCase());
      tag.dataset.level=level;key.append(tag);
    }
    if(optional.length)key.append(node('span',count(optional)+' of '+optional.length+' preferred'));
    list.replaceChildren(node('p','Local estimate from this letter only. Each qualification counts once. Partial evidence earns no point. Select a row to compare both passages or correct a match. Corrections stay in this browser.'));
    for(const [name,items] of [['Core requirements',primary],['Preferred qualifications',optional]]){
      if(!items.length)continue;
      list.append(node('h3',name+' · '+count(items)+' of '+items.length));
      for(const r of items){
        const b=button('',()=>showSource(r.number),'req-link');b.dataset.level=r.status;
        b.append(node('span',r.number,'req-num'),node('span',r.text),node('span',levels[r.status],'req-status'));
        list.append(b);
      }
    }
  }
  function updateCoverage(){
    rows=LetterCoverage.analyze(requirements,input.value);
    for(const row of rows){
      if(!Object.hasOwn(manual,row.text))continue;
      const custom=manual[row.text];
      if(!custom||!Object.hasOwn(levels,custom.status))continue;
      const start=input.value.indexOf(custom.quote);
      if(custom.status!=='missing'&&(start<0||!input.value.split('\n').includes(custom.context)))continue;
      row.status=custom.status;row.reason='Your assessment for this draft.';
      row.refs=custom.quote?[{start,end:start+custom.quote.length,quote:custom.quote}]:[];
    }
    renderSummary();renderCitations();
    if(active)showDetails(rows.find(r=>r.number===active));
  }
  review.onclick=()=>{
    if(!list.hidden){closeList();return}
    clearFocus();renderSummary();renderCitations();
    list.hidden=false;review.textContent='Collapse ▴';review.setAttribute('aria-expanded','true');
  };
  function mode(view){
    preview=view==='pdf';citationView=view==='cite';
    image.hidden=!preview;
    paper.hidden=!draft||preview;
    input.hidden=view!=='edit';
    cited.hidden=!citationView;
    for(const [key,value] of [['write','edit'],['cite','cite'],['view-pdf','pdf']])
      el(key).setAttribute('aria-pressed',String(view===value));
    if(!preview&&image.src){URL.revokeObjectURL(image.src);image.removeAttribute('src')}
    paper.parentElement.scrollTop=0;fit();renderCitations();
    if(active)showDetails(rows.find(r=>r.number===active));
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
    clearFocus();closeList();updateCoverage();mode('cite');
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
    requirements=[];manual={};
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
    const reset=Object.keys(manual).filter(key=>manual[key]?.status==='missing');
    for(const key of reset)delete manual[key];
    if(reset.length)try{localStorage.setItem(archiveKey,JSON.stringify(manual))}catch{}
    fit();updateCoverage();state('Saving…','busy');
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
  el('cite').onclick=()=>mode('cite');
  el('write').onclick=()=>{mode('edit');input.focus({preventScroll:true})};
  el('view-pdf').onclick=()=>run(async()=>{
    if(preview)return;
    state('Rendering…','busy');
    const blob=await request('preview',id,{version:draft.version});
    image.src=URL.createObjectURL(blob);mode('pdf');state('PDF preview');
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
