// Render a private per-job variant of the installed HTML. Originals stay intact.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';
const {html,changes}=JSON.parse(readFileSync(0,'utf8'));
const dest=process.argv[2];
const {chromium}=createRequire(import.meta.url)(join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const executablePath=process.env.PRINT_CHROMIUM || (existsSync(chromium.executablePath())?chromium.executablePath():'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const browser=await chromium.launch({executablePath});
try {
  const page=await browser.newPage({offline:true,javaScriptEnabled:false});
  await page.emulateMedia({media:'print'});
  await page.setContent(html);
  const fit=await page.evaluate(async changes=>{
    const clean=t=>{
      if(typeof t!=='string'||!t.trim())throw new Error('Empty or invalid résumé field');
      return t.trim();
    };
    document.querySelector('.download-bar')?.remove();
    if('headline' in changes)document.querySelector('.headline').textContent=clean(changes.headline);
    if('summary' in changes)document.querySelector('.page>p').innerText=clean(changes.summary);
    const roles=[...document.querySelectorAll('article')];
    for(const [company,bullets] of Object.entries(changes.bullets||{})){
      const matches=roles.filter(art=>{
        const title=art.querySelector('strong').textContent.trim();
        const org=art.querySelector('strong + span')?.textContent.replace(/^—\s*/,'').trim();
        return org===company||title===company;
      });
      if(matches.length!==1||!Array.isArray(bullets)||!bullets.length)throw new Error('Invalid employer or bullets');
      matches[0].querySelector('ul').replaceChildren(...bullets.map(text=>{
        const li=document.createElement('li');li.textContent=clean(text);return li;
      }));
    }
    await document.fonts.ready;
    const sheet=document.querySelector('.page');
    return [sheet.lastElementChild.getBoundingClientRect().bottom,
      [...sheet.querySelectorAll('li,.heading,.details,.links,article,header,section,p')].some(e=>e.scrollWidth>e.clientWidth+1),
      document.querySelector('header').scrollHeight>document.querySelector('header').clientHeight+1];
  },changes);
  assert(fit[0]<1050&&!fit[1]&&!fit[2],'Tailored résumé overflows. Shorten text and retry.');
  const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true,tagged:true});
  assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1);
  writeFileSync(dest+'.html',await page.content(),{mode:0o600});
  writeFileSync(dest+'.pdf',pdf,{mode:0o600});
} finally {await browser.close()}
