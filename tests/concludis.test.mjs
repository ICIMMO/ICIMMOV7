import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isIcJob, safeMarkup, renderDetail, renderList, renderFilters, renderCareer, renderSitemap, publishJobs, collectJobs, configuration, extractBearer } from '../scripts/concludis-lib.mjs';

const mkJob = (id = 432895, board = 4) => ({
  id, status: 'active', listed: true, title: 'Junior Business Analyst (m/w/d)',
  earliest_entry_date: '2027-01-01', public_published: true, public_applicable: true,
  public_start_date: '2026-11-30', public_end_date: '2027-03-01',
  boards: [{ id: board, name: board === 4 ? 'Wisag' : 'IC Immobilien' }],
  primary_company: { id: 2203, name: 'IC Immobilien Holding GmbH', city:'Frankfurt am Main', postal_code:'60314',address:'Hanauer Landstraße 293' },
  primary_usergroup: { id: 1300, name:'[IC Immobilien]' },
  category: {name:'Finanz- und Rechnungswesen'},jobgroup1:[{name:'Immobilienwirtschaft'}],
  schedule: {name:'Vollzeit / Teilzeit'},
  contact: {firstname:'Test',lastname:'Recruiting',email:'recruiting@example.org'},
  locations: [{city:'Berlin',country_code:'DE',postal_code:'10963',active:true}],
  apply_url: `https://wisag.concludis.de/bewerber/landingpage.php?prj=538P${id}&lang=de_DE&ie=1`,
  jobad: {containers: [
    {type:'company_description',container_type:'text',contenthtml:'<div>Willkommen bei IC</div>'},
    {type:'ptask',container_type:'text',contenthtml:'<h3>Ihr Aufgabengebiet:</h3><p>Aufgaben und <strong>Analyse</strong></p><ul><li>Reportings pflegen</li></ul>'},
    {type:'pquali',container_type:'text',contenthtml:'<h3>Unser Anforderungsprofil</h3><ul><li>Excel</li></ul>'},
    {type:'pfeature',container_type:'text',contenthtml:'<h3>Ihre Vorteile</h3><ul><li>Flexible Arbeitszeiten</li></ul>'},
  ]},
});
const cfg = { boards:[12,4], companies:[2203], usergroups:[1300] };
const template = await readFile(new URL('../templates/concludis-detail.html',import.meta.url),'utf8');
const career = await readFile(new URL('../public/karriere/index.html',import.meta.url),'utf8');
const sitemap = await readFile(new URL('../public/sitemap.xml',import.meta.url),'utf8');

test('IC jobs on WISAG board are included, inactive and other company jobs excluded', () => {
  assert.equal(isIcJob(mkJob(),cfg,'2026-12-01'),true);
  assert.equal(isIcJob({...mkJob(),status:'inactive'},cfg,'2026-12-01'),false);
  assert.equal(isIcJob({...mkJob(),public_published:false},cfg,'2026-12-01'),false);
  assert.equal(isIcJob({...mkJob(),primary_company:{id:5}},cfg,'2026-12-01'),false);
  assert.equal(isIcJob({...mkJob(),public_end_date:'2026-10-01'},cfg,'2026-12-01'),false);
});

test('Untrusted Concludis markup is escaped and only structural tags preserved', () => {
  const html = safeMarkup('<h3 onclick="alert(1)">Test</h3><p>X<script>run()</script><a href="javascript:alert(1)">Link</a><img src=x onerror=alert(1)></p><ul><li>A &amp; B</li></ul>');
  assert.match(html, /<h2>Test<\/h2>/);
  assert.match(html, /<ul class="kd-list"><li>A &amp; B<\/li><\/ul>/);
  assert.doesNotMatch(html, /onclick|javascript:|<script|onerror|<img|run\(\)/);
});

test('Real template, SEO, own job detail URL and Concludis application URL', () => {
  const html = renderDetail(mkJob(),template);
  assert.match(html, /<h1 id="jobTitle">Junior Business Analyst/);
  assert.match(html, /<section class="kd-body">/);
  assert.match(html, /<ul class="kd-benefits">/);
  assert.match(html, /https:\/\/www.ic-group.de\/karriere\/stellen\/432895\//);
  assert.match(html, /"JobPosting"/);
  assert.match(html, /"addressLocality":"Berlin"/);
  assert.match(html, /href="https:\/\/wisag.concludis.de\/bewerber\/landingpage.php\?/);
  assert.doesNotMatch(html, /Junior Buchhalter \(m\/w\/d\)/);
});

test('Career markup unchanged outside designated filter/list section',()=>{
  const originalPrefix = career.slice(0,career.indexOf('<!-- CONCLUDIS_FILTER_START -->'));
  const originalSuffix = career.slice(career.indexOf('<!-- CONCLUDIS_LIST_END -->')+'<!-- CONCLUDIS_LIST_END -->'.length);
  const rendered = renderCareer([mkJob()],career);
  // Einzige gewollte Änderung oberhalb der Liste: die Stellenzahl im Hero.
  const heroCount = /(<!-- CONCLUDIS_COUNT_START -->)[\s\S]*?(<!-- CONCLUDIS_COUNT_END -->)/;
  assert.match(rendered, /<!-- CONCLUDIS_COUNT_START -->\s*1\s*<!-- CONCLUDIS_COUNT_END -->/);
  assert.ok(rendered.replace(heroCount,'$1$2').startsWith(originalPrefix.replace(heroCount,'$1$2')));
  assert.ok(rendered.endsWith(originalSuffix));
  assert.match(rendered, /<b data-kj-count>1<\/b> Stelle/);
  assert.match(rendered, /href="\/karriere\/stellen\/432895\/"/);
  assert.match(rendered, /data-orte="Berlin"/);
  assert.doesNotMatch(rendered,/href="\/karriere\/stellen\/junior-buchhalter-berlin\/"/);
});

test('Static sitemap contains fresh jobs, no obsolete manually maintained slug',()=>{
  const xml = renderSitemap([mkJob()],sitemap);
  assert.match(xml,/karriere\/stellen\/432895\//);
  assert.doesNotMatch(xml,/karriere\/stellen\/junior-buchhalter-berlin/);
});

test('Publisher writes pages and cleans obsolete numeric job pages after successful sync', async() => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'ic-concludis-test-'));
  try {
    await mkdir(path.join(dir,'public','karriere','stellen','123'), {recursive:true});
    await mkdir(path.join(dir,'templates'),{recursive:true});
    await writeFile(path.join(dir,'public','karriere','stellen','123','index.html'),'stale');
    await writeFile(path.join(dir,'templates','concludis-detail.html'),template);
    await writeFile(path.join(dir,'public','karriere','index.html'),career);
    await writeFile(path.join(dir,'public','sitemap.xml'),sitemap);
    assert.equal(await publishJobs([mkJob()],dir),1);
    const html = await readFile(path.join(dir,'public','karriere','stellen','432895','index.html'),'utf8');
    assert.match(html, /Junior Business Analyst/);
    await assert.rejects(readFile(path.join(dir,'public','karriere','stellen','123','index.html')));
    assert.equal(JSON.parse(await readFile(path.join(dir,'.concludis-state.json'),'utf8')).count,1);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('Collector includes IC jobs on boards 12 and 4 and ignores inactive IC and other WISAG jobs',async()=>{
  const savedFetch = globalThis.fetch;
  const good1=mkJob(425138,12),good2=mkJob(432895,4);
  const inactive={...mkJob(406061,12),status:'inactive',public_published:false,public_applicable:false};
  const other={...mkJob(500000,4),primary_company:{id:5555,name:'Other'}};
  const calls = [];
  globalThis.fetch = async (input,opts={})=>{
    const url=new URL(input);calls.push(url);
    let body;
    if(url.pathname.endsWith('/auth/token')) body={token:'TESTTOKEN'};
    else if(url.pathname.endsWith('/projects')) {
      const board=Number(url.searchParams.get('boards'));
      body={projects: board===12 ? [good1,inactive] : [good2,other],count:2,page:1,items_per_page:100};
    } else if(url.pathname.endsWith('/projects/project')) {
      const id=Number(url.searchParams.get('id'));
      body={project:id===425138?good1:good2};
    } else throw Error('unrecognized url '+url);
    return {ok:true,json:async()=>body};
  };
  try {
    const c=configuration();c.username='test';c.password='test';c.bearerToken=undefined;
    const jobs=await collectJobs(c);
    assert.deepEqual(jobs.map(x=>x.id).sort(),[425138,432895]);
    assert.ok(calls.filter(u=>u.pathname.endsWith('/projects')).every(u=>u.searchParams.get('ipp')==='100'));
    assert.equal(calls.filter(u=>u.pathname.endsWith('/projects/project')).length,2);
    assert.ok(calls.filter(u=>u.pathname.endsWith('/projects/project')).every(u=>u.searchParams.getAll('show[]').length===2));
  } finally {globalThis.fetch=savedFetch;}
});


test('Authentication token parser supports nested envelopes, bearer prefixes and legacy value',()=>{
  assert.equal(extractBearer({data:{access_token:'NESTED_ACCESS_TOKEN'}}),'NESTED_ACCESS_TOKEN');
  assert.equal(extractBearer({response:{token:{value:'LEGACY_TOKEN'}}}),'LEGACY_TOKEN');
  assert.equal(extractBearer({authorization:'Bearer HEADER_TOKEN'}),'HEADER_TOKEN');
  assert.equal(extractBearer('ROOT_TOKEN'),'ROOT_TOKEN');
  assert.equal(extractBearer({status:'error',message:'bad credentials'}),null);
});

test('Auto authentication tries form when JSON has no token and continues job fetching',async()=>{
  const savedFetch=globalThis.fetch;
  const job=mkJob(432895,4);
  const attempts=[];
  globalThis.fetch=async (input,opts={})=>{
    const url=new URL(input);
    if(url.pathname.endsWith('/auth/token')) {
      attempts.push(opts.headers['Content-Type']||'basic');
      const body=opts.headers['Content-Type']==='application/json' ? {status:'not valid here'} : {result:{access_token:'FORM_TOKEN'}};
      return {ok:true,json:async()=>body};
    }
    if(url.pathname.endsWith('/projects')) {
      return {ok:true,json:async()=>({projects:url.searchParams.get('boards')==='4'?[job]:[], count:url.searchParams.get('boards')==='4'?1:0})};
    }
    if(url.pathname.endsWith('/projects/project')) return {ok:true,json:async()=>({project:job})};
    throw new Error('Unexpected request');
  };
  try {
    const c=configuration();c.authMode='auto';c.username='test';c.password='test';c.bearerToken=undefined;
    const jobs=await collectJobs(c);
    assert.deepEqual(jobs.map(j=>j.id),[432895]);
    assert.deepEqual(attempts,['application/json','application/x-www-form-urlencoded']);
  } finally {globalThis.fetch=savedFetch;}
});

test('Auth diagnostic never outputs user credentials or raw response values',async()=>{
  const savedFetch=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>({error:'SENSITIVE_TEST_TOKEN_XYZ',message:'private',status:'invalid'})});
  try {
    const c=configuration();c.authMode='auto';c.username='PRIVATE_USERNAME';c.password='PRIVATE_PASSWORD';c.bearerToken=undefined;
    await assert.rejects(collectJobs(c), err=>{
      assert.match(err.message,/POST \/auth\/token/);
      assert.match(err.message,/Felder/);
      assert.doesNotMatch(err.message,/SENSITIVE_TEST_TOKEN_XYZ|PRIVATE_USERNAME|PRIVATE_PASSWORD/);
      return true;
    });
  } finally {globalThis.fetch=savedFetch;}
});

test('HTML-kodierte Concludis-Titel werden nicht doppelt kodiert',()=>{
  const job = mkJob(); job.title = 'Assistant (m/w/d) Accounting &amp; Operations';
  const rendered = renderCareer([job],career);
  assert.match(rendered, /class="kj-title">Assistant \(m\/w\/d\) Accounting &amp; Operations</);
  assert.doesNotMatch(rendered, /&amp;amp;/);
  const html = renderDetail(job,template);
  assert.doesNotMatch(html, /&amp;amp;/);
});
