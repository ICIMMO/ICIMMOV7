/**
 * IC Immobilien – Concludis 2.0 synchronisation and static rendering.
 * No API credentials, access tokens or raw API responses are written to public/.
 * Node.js >=20, no npm dependencies required.
 */
import { readFile, writeFile, mkdir, rename, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC = path.join(PROJECT_ROOT, 'public');
const DETAIL_DIR = path.join(PUBLIC, 'karriere', 'stellen');
const STATE_PATH = path.join(PROJECT_ROOT, '.concludis-state.json');
const SITE_ORIGIN = 'https://www.ic-group.de';

function envString(key, fallback) { return process.env[key] || fallback; }
function envIds(key, fallback) {
  return envString(key, fallback).split(',').map(s => Number(s.trim())).filter(Number.isSafeInteger);
}
export function configuration() {
  const endpoint = envString('CONCLUDIS_API_BASE', 'https://wisag.concludis.de/api/2.0').replace(/\/+$/, '');
  const base = endpoint.endsWith('/de_DE') ? endpoint.slice(0, -6) : endpoint;
  if (!/^https:\/\//.test(base)) throw new Error('CONCLUDIS_API_BASE muss eine HTTPS-URL sein.');
  return {
    base, username: process.env.CONCLUDIS_USERNAME,
    password: process.env.CONCLUDIS_PASSWORD,
    bearerToken: process.env.CONCLUDIS_BEARER_TOKEN,
    boards: envIds('CONCLUDIS_BOARDS', '12,4'),
    companies: envIds('CONCLUDIS_COMPANY_IDS', '2203'),
    usergroups: envIds('CONCLUDIS_USERGROUP_IDS', '1300'),
    authMode: envString('CONCLUDIS_AUTH_MODE', 'auto'),
    authUsernameField: envString('CONCLUDIS_AUTH_USERNAME_FIELD', 'username'),
    authPasswordField: envString('CONCLUDIS_AUTH_PASSWORD_FIELD', 'password'),
    projectIdParam: envString('CONCLUDIS_PROJECT_ID_PARAM', 'id'),
    boardParam: envString('CONCLUDIS_BOARD_PARAM', 'boards'),
    showParam: envString('CONCLUDIS_SHOW_PARAM', 'show[]'),
    allowEmpty: process.env.CONCLUDIS_ALLOW_EMPTY === '1',
    locale: 'de_DE',
  };
}

class HttpError extends Error { constructor(status, text) { super(`Concludis HTTP ${status}: ${text}`); this.status = status; } }
async function requestJson(url, options = {}) {
  let response;
  try { response = await fetch(url, { signal: AbortSignal.timeout(30000), ...options }); }
  catch (e) { throw new Error(`Concludis-Verbindung fehlgeschlagen: ${e.message}`); }
  // Do not leak authentication response bodies (could contain tokens or internals).
  if (!response.ok) throw new HttpError(response.status, response.statusText);
  try { return await response.json(); }
  catch { throw new Error(`Concludis lieferte kein gültiges JSON (${url.pathname}).`); }
}

/**
 * Read tokens from several common API response envelopes. Never log token values.
 * The exact tenant-specific Concludis token response was not available at build time.
 */
export function extractBearer(response) {
  const tokenKeys = ['access_token','accessToken','bearer_token','bearerToken',
    'auth_token','authToken','api_token','apiToken','jwt','token','value','bearer','authorization','access'];
  const envelopeKeys = ['data','result','response','auth','authentication',
    'authorization','credentials','payload','session','token_data','tokenData','tokens'];
  function valueAsToken(value) {
    if (typeof value !== 'string') return null;
    const candidate = value.trim().replace(/^Bearer\s+/i,'').trim();
    // Avoid mistaking a human-readable error message for a token.
    return candidate.length >= 6 && !/\s/.test(candidate) ? candidate : null;
  }
  function scan(value, depth = 0, tokenPosition = false) {
    if (depth > 7 || value == null) return null;
    if (typeof value === 'string') return tokenPosition ? valueAsToken(value) : null;
    if (typeof value !== 'object') return null;
    if (Array.isArray(value)) {
      for (const entry of value.slice(0, 10)) {
        const token = scan(entry, depth + 1);
        if (token) return token;
      }
      return null;
    }
    for (const key of tokenKeys) {
      if (!Object.hasOwn(value, key)) continue;
      const token = scan(value[key], depth + 1, true);
      if (token) return token;
    }
    for (const key of envelopeKeys) {
      if (!Object.hasOwn(value, key)) continue;
      const token = scan(value[key], depth + 1, false);
      if (token) return token;
    }
    return null;
  }
  if (typeof response === 'string') return valueAsToken(response);
  return scan(response);
}

/** Only JSON property *names* and types, never any response values/secrets. */
function authResponseShape(value) {
  if (typeof value === 'string') return 'JSON-Zeichenfolge';
  if (Array.isArray(value)) return 'JSON-Liste';
  if (!value || typeof value !== 'object') return `JSON-${typeof value}`;
  const keys = Object.keys(value).filter(k => /^[a-z][a-z0-9_]{0,39}$/i.test(k)).slice(0, 12);
  const fields = keys.map(k => `${k}:${Array.isArray(value[k]) ? 'Liste' : typeof value[k]}`).join(', ');
  return `Felder ${fields || '(keine erkennbaren)'}`;
}

async function authenticate(cfg) {
  if (cfg.bearerToken) return cfg.bearerToken;
  if (!cfg.username || !cfg.password) throw new Error('CONCLUDIS_USERNAME und CONCLUDIS_PASSWORD sind für den Server-Sync erforderlich.');
  const url = new URL(`${cfg.base}/${cfg.locale}/auth/token`);
  const creds = { [cfg.authUsernameField || 'username']: cfg.username, [cfg.authPasswordField || 'password']: cfg.password };
  const mode = cfg.authMode || 'auto';
  if (!['auto','json','form','basic'].includes(mode)) throw new Error('CONCLUDIS_AUTH_MODE muss auto, json, form oder basic sein.');
  const modes = mode === 'auto' ? ['json','form','basic'] : [mode];
  const diagnostics = [];
  for (const attempt of modes) {
    const options = { method: 'POST', headers: { Accept: 'application/json' } };
    if (attempt === 'form') {
      options.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      options.body = new URLSearchParams(creds).toString();
    } else if (attempt === 'basic') {
      options.headers.Authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`;
    } else {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(creds);
    }
    let payload;
    try { payload = await requestJson(url, options); }
    catch (e) {
      // Alternative encodings can be accepted by different Concludis installations.
      if (e instanceof HttpError && [400, 401, 403, 415, 422].includes(e.status)) {
        diagnostics.push(`${attempt}: HTTP ${e.status}`);
        continue;
      }
      throw e;
    }
    const token = extractBearer(payload);
    if (token) return token;
    diagnostics.push(`${attempt}: ${authResponseShape(payload)}`);
  }
  throw new Error(`POST /auth/token: kein nutzbarer Token gefunden (${diagnostics.join(' | ')}). `+
    'Bitte nur diese Feldnamen-/Statusdiagnose weitergeben, niemals die Tokenwerte oder Zugangsdaten.');
}

function authHeaders(token) { return { Authorization: `Bearer ${token}`, Accept: 'application/json' }; }
function boardIn(project, id) { return (project.boards || []).some(b => Number(b.id) === id); }

/** Query syntax customizable in environment; server-side validation prevents mixing other WISAG boards. */
async function fetchBoard(cfg, token, boardId) {
  // Swagger/PHP installations differ in how they serialize an int[] in the URL.
  // Probe the first page and reject syntaxes that ignore the board filter.
  const queryNames = [cfg.boardParam, 'boards[]', 'boards[0]', 'boards'].filter((v,i,a) => a.indexOf(v) === i);
  let lastError;
  for (const boardParam of queryNames) {
    const projects = [];
    let count;
    let failed = false;
    for (let page = 1; page <= 1000; page++) {
      const url = new URL(`${cfg.base}/${cfg.locale}/projects`);
      url.searchParams.set('published', '2');
      url.searchParams.set('applicable', '2');
      url.searchParams.set(boardParam, String(boardId));
      url.searchParams.set('page', String(page));
      url.searchParams.set('ipp', '100');
      let response;
      try { response = await requestJson(url, { headers: authHeaders(token) }); }
      catch (e) {
        if (e instanceof HttpError && [400, 422].includes(e.status)) { lastError=e; failed=true; break; }
        throw e;
      }
      if (!Array.isArray(response.projects)) throw new Error('GET /projects: projects ist keine Liste.');
      if (response.projects.some(p => !boardIn(p, boardId))) {
        lastError = new Error(`Board-Filter ${boardId} mit Parameter ${boardParam} wurde ignoriert.`);
        failed = true;
        break;
      }
      count = Number.isFinite(Number(response.count)) ? Number(response.count) : undefined;
      projects.push(...response.projects);
      if (!response.projects.length || (count !== undefined && projects.length >= count) || response.projects.length < 100) {
        // If a PHP array query style is silently interpreted as an empty filter,
        // try the other parameter spellings before concluding there are zero jobs.
        if (projects.length === 0 && boardParam !== queryNames[queryNames.length - 1]) { failed = true; break; }
        return projects;
      }
    }
    if (!failed) throw new Error(`Paginierung für Stellenbörse ${boardId} überschreitet die Sicherheitsgrenze.`);
  }
  throw lastError || new Error(`Board ${boardId} konnte nicht gefiltert werden.`);
}

export function isIcJob(project, cfg, today = berlinToday()) {
  if (!project || !Number.isSafeInteger(Number(project.id))) return false;
  if (!cfg.companies.includes(Number(project.primary_company?.id))) return false;
  if (!cfg.usergroups.includes(Number(project.primary_usergroup?.id))) return false;
  if (project.status !== 'active' || project.listed === false) return false;
  if (project.public_published !== true || project.public_applicable !== true) return false;
  if (project.public_start_date && project.public_start_date > today) return false;
  if (project.public_end_date && project.public_end_date < today) return false;
  return true;
}
export function berlinToday(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

async function fetchDetail(cfg, token, id) {
  // The documented endpoint is /projects/project. IDs and array query styles can
  // vary across installations; they can be overridden without changing source.
  const paramCandidates = [cfg.projectIdParam, 'id', 'project_id', 'projectId', 'pid', 'project'].filter((v,i,a) => a.indexOf(v) === i);
  const showCandidates = [cfg.showParam, 'show[0]', 'show'].filter((v,i,a) => a.indexOf(v) === i);
  let error;
  for (const idParam of paramCandidates) {
    for (const showParam of showCandidates) {
      const url = new URL(`${cfg.base}/${cfg.locale}/projects/project`);
      url.searchParams.set(idParam, String(id));
      if (showParam === 'show[0]') {
        url.searchParams.set('show[0]', 'jobad_structured');
        url.searchParams.set('show[1]', 'locations');
      } else {
        url.searchParams.append(showParam, 'jobad_structured');
        url.searchParams.append(showParam, 'locations');
      }
      let result;
      try { result = await requestJson(url, { headers: authHeaders(token) }); }
      catch (e) {
        error = e;
        if (e instanceof HttpError && [400, 404, 422].includes(e.status)) continue;
        throw e;
      }
      const job = result.project || result;
      if (Number(job.id) !== Number(id)) { error = new Error(`GET /projects/project gab nicht Projekt ${id} zurück.`); continue; }
      if (!Array.isArray(job.jobad?.containers) || !job.jobad.containers.length) {
        error = new Error(`Projekt ${id}: jobad.containers fehlt. CONCLUDIS_SHOW_PARAM prüfen.`);
        continue;
      }
      if (!Array.isArray(job.locations)) {
        error = new Error(`Projekt ${id}: locations fehlt. CONCLUDIS_SHOW_PARAM prüfen.`);
        continue;
      }
      return job;
    }
  }
  throw error || new Error(`Projekt ${id} konnte nicht gelesen werden.`);
}

export async function collectJobs(cfg = configuration()) {
  const token = await authenticate(cfg);
  const lists = await Promise.all(cfg.boards.map(b => fetchBoard(cfg, token, b)));
  const unique = new Map();
  for (const job of lists.flat()) if (isIcJob(job, cfg)) unique.set(Number(job.id), job);
  const result = [];
  // Detailed calls ONLY for identified IC projects (not thousands of WISAG roles).
  for (const listJob of unique.values()) {
    const detail = await fetchDetail(cfg, token, listJob.id);
    if (!isIcJob(detail, cfg)) throw new Error(`Projekt ${listJob.id} wurde beim Detailabruf deaktiviert. Sync wiederholen.`);
    validateJob(detail);
    result.push(detail);
  }
  return result.sort((a,b) => titleOf(a).localeCompare(titleOf(b), 'de') || Number(a.id) - Number(b.id));
}

function validateJob(job) {
  if (!Number.isSafeInteger(Number(job.id)) || Number(job.id) <= 0) throw new Error('Ungültige Stellen-ID.');
  if (!job.title || typeof job.title !== 'string') throw new Error(`Projekt ${job.id}: Titel fehlt.`);
  safeApplyUrl(job.apply_url);
  if (!job.jobad.containers.some(c => c.type === 'ptask' || c.type === 'pquali')) {
    throw new Error(`Projekt ${job.id}: keine Aufgaben/Anforderungen im Stellenmarkup.`);
  }
}
function escapeHtml(text) {
  return String(text ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|auml|Auml|ouml|Ouml|uuml|Uuml|szlig);/gi, (whole, entity) => {
    const names = { amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',auml:'ä',ouml:'ö',uuml:'ü',szlig:'ß' };
    if (entity[0] === '#') {
      const hex = entity[1].toLowerCase() === 'x', n = parseInt(entity.slice(hex?2:1), hex?16:10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    }
    const lower = entity.toLowerCase();
    if (entity[0] === entity[0].toUpperCase() && /[a-z]/i.test(entity[0]) && lower in names && !['amp','lt','gt','quot','apos','nbsp','szlig'].includes(lower)) return names[lower].toUpperCase();
    return names[lower] ?? whole;
  });
}
// Concludis liefert Textfelder (Titel, Kategorie, Ort) teils bereits HTML-kodiert,
// z. B. "Accounting &amp; Operations". Vor der Ausgabe einmal dekodieren, sonst
// entsteht beim Escapen "&amp;amp;" und auf der Seite steht sichtbar "&amp;".
function cleanText(value) { return decodeEntities(value).replace(/\s+/g,' ').trim(); }
function titleOf(job) { return cleanText(job.title); }
function stripDangerousSections(input) {
  return String(input || '').replace(/<!--[\s\S]*?-->/g,'').replace(/<(script|style|iframe|object|svg|form|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
}
export function plainText(input) {
  return decodeEntities(stripDangerousSections(input).replace(/<[^>]*>/g,' ').replace(/\s+/g,' ')).trim();
}
export function safeMarkup(input, benefits = false) {
  // No third-party HTML / attributes reach the page. Only harmless structural tags
  // survive; each text node is escaped again after entity decoding.
  const allowed = new Set(['p','div','ul','ol','li','strong','b','em','i','br','h1','h2','h3','h4']);
  const tokens = stripDangerousSections(input).match(/<[^>]*>|[^<]+/g) || [];
  const output = [];
  for (const token of tokens) {
    if (!token.startsWith('<')) { output.push(escapeHtml(decodeEntities(token))); continue; }
    const m = token.match(/^<\s*(\/?)\s*([a-z][a-z0-9]*)\b/i);
    if (!m || !allowed.has(m[2].toLowerCase())) continue;
    let tag = m[2].toLowerCase();
    if (/^h[1234]$/.test(tag)) tag = 'h2';
    if (tag === 'br') { output.push('<br>'); continue; }
    if (tag === 'ul' && !m[1]) { output.push(`<ul class="${benefits ? 'kd-benefits' : 'kd-list'}">`); continue; }
    output.push(`<${m[1] ? '/' : ''}${tag}>`);
  }
  return output.join('');
}
function safeApplyUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Bewerbungs-URL ungültig.'); }
  if (url.protocol !== 'https:' || url.hostname !== 'wisag.concludis.de' || !url.pathname.startsWith('/bewerber/')) {
    throw new Error('Bewerbungs-URL zeigt nicht sicher auf Concludis.');
  }
  return url.href;
}
function locationsOf(job) {
  const array = (job.locations || []).filter(l => l?.active !== false && l?.city).map(l => ({
    city: cleanText(l.city), zip: String(l.postal_code || '').trim(), country: l.country_code || 'DE',
  }));
  if (!array.length) {
    // Teaser is a fallback only for missing/empty locations, not another source of truth.
    return plainText(job.teaser).split(',').map(city => ({city:city.trim(),zip:'',country:'DE'})).filter(l=>l.city);
  }
  return array.filter((l, i, a) => a.findIndex(x => x.city === l.city) === i);
}
function citiesOf(job) { return locationsOf(job).map(l=>l.city); }
function fieldOf(job) { return cleanText(job.category?.name || job.jobgroup1?.[0]?.name) || 'Weitere Bereiche'; }
function groupOf(job) { return job.jobgroup1?.map(g=>g.name).join(' / ') || 'Immobilienwirtschaft'; }
function scheduleOf(job) { return job.schedule?.name || 'Nach Vereinbarung'; }
function startOf(job) {
  const value = job.earliest_entry_date;
  if (!value || value === '0000-00-00' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'nach Vereinbarung';
  return `${value.slice(8,10)}.${value.slice(5,7)}.${value.slice(0,4)}`;
}
function teaserOf(job) {
  const content = job.jobad.containers.find(c => c.type === 'ptask')?.contenthtml || '';
  const text = plainText(content).replace(/^Ihr Aufgabengebiet:\s*/i, '').trim();
  if (!text) return 'Entdecken Sie Ihre Möglichkeiten bei der IC Immobilien Gruppe.';
  return text.length > 195 ? text.slice(0, 192).replace(/\s+\S*$/,'') + ' …' : text;
}
function imageFor(job) {
  const name = citiesOf(job)[0]?.toLowerCase() || '';
  const images = { berlin:'berlin', hamburg:'hamburg', 'frankfurt am main':'frankfurt',
    frankfurt:'frankfurt', düsseldorf:'duesseldorf', duesseldorf:'duesseldorf', münchen:'muenchen',
    stuttgart:'stuttgart', chemnitz:'chemnitz' };
  return images[name] ? `/assets/img/standorte/${images[name]}.webp` : '/assets/img/allgemein/gebaeude-01.webp';
}
function linkButton(label, href, css = 'btn btn-primary') {
  return `<a class="${css}" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label} <span class="arrow">↗</span></a>`;
}
function markHtmlBlock(job, type) {
  const items = (job.jobad.containers || []).filter(c => c.type === type && c.container_type === 'text' && c.contenthtml);
  if (!items.length) return '';
  let content = items.map(c => safeMarkup(c.contenthtml, type === 'pfeature')).join('\n');
  if (!/<h2(?:>|\s)/i.test(content)) {
    const defaultTitle = { company_description:'Willkommen bei der IC Immobilien Gruppe', ptask:'Ihr Aufgabengebiet', pquali:'Unser Anforderungsprofil',pfeature:'Ihre Vorteile',pclosing:'Wir freuen uns auf Ihre Bewerbung' }[type];
    content = `<h2>${defaultTitle}</h2>\n${content}`;
  }
  const className = type === 'pclosing' ? 'kd-block kd-closing' : 'kd-block';
  if (type === 'pclosing') content += `\n${linkButton('Jetzt bewerben', safeApplyUrl(job.apply_url))}`;
  return `<section class="${className}">\n${content}\n</section>`;
}
function contactHtml(job) {
  const contact = job.contact || job.creator || {};
  const name = [contact.firstname, contact.lastname].filter(Boolean).join(' ') || 'Recruiting-Team';
  const phone = contact.phone ? `<a class="kd-contact-link" href="tel:${escapeHtml(String(contact.phone).replace(/[^\d+]/g,''))}">${escapeHtml(contact.phone)}</a>` : '';
  const email = contact.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email) ? `<a class="kd-contact-link" href="mailto:${escapeHtml(contact.email)}">${escapeHtml(contact.email)}</a>` : '';
  const company = job.primary_company || {};
  const address = [company.name, company.address, [company.postal_code, company.city].filter(Boolean).join(' ')].filter(Boolean).map(escapeHtml).join('<br>');
  return `<div class="kd-card"><p class="kd-card-kicker">Ihre Ansprechperson</p><p class="kd-contact-name">${escapeHtml(name)}</p>${phone}${email}<address>${address}</address></div>`;
}
function fact(label, value) { return `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`; }
export function renderMain(job) {
  validateJob(job);
  const place = citiesOf(job).join(', ') || 'Deutschland';
  const title = escapeHtml(titleOf(job));
  const apply = safeApplyUrl(job.apply_url);
  const detail = ['company_description','ptask','pquali','pfeature','pclosing'].map(type => markHtmlBlock(job,type)).join('\n');
  const applyHero = linkButton('Jetzt bewerben', apply, 'btn btn-white');
  return `<main class="career-page kd" id="stelle" aria-labelledby="jobTitle">
<section class="kd-hero">
<div class="kd-hero-media" aria-hidden="true"><img src="${imageFor(job)}" alt="" decoding="async" onerror="this.remove()"></div>
<div class="grid-overlay" aria-hidden="true"></div>
<div class="wrap kd-hero-inner">
<nav class="kd-crumbs" aria-label="Brotkrumen"><a href="/karriere/">Karriere</a><span aria-hidden="true">/</span><a href="/karriere/#stellen">Offene Stellen</a><span aria-hidden="true">/</span><span>${escapeHtml(place)}</span></nav>
<p class="kd-kz">Kennziffer ${Number(job.id)}</p>
<h1 id="jobTitle">${title}</h1>
<dl class="kd-facts">${fact('Berufsfeld',fieldOf(job))}${fact('Geschäftsbereich',groupOf(job))}${fact('Ort',place)}${fact('Startdatum',startOf(job))}${fact('Arbeitszeit',scheduleOf(job))}</dl>
<div class="kd-hero-cta">${applyHero}<a class="btn btn-ghost" href="/karriere/#stellen">Alle Stellen <span class="arrow">←</span></a></div>
</div></section>
<section class="kd-body"><div class="wrap kd-grid"><article class="kd-content">
${detail}
</article><aside class="kd-side">
<div class="kd-card kd-card--apply"><p class="kd-card-kicker">${escapeHtml(place)} · ${escapeHtml(scheduleOf(job))}</p><p class="kd-card-title">${title}</p>${linkButton('Jetzt bewerben',apply)}<p class="kd-card-note">Bewerbung online in wenigen Minuten</p></div>
${contactHtml(job)}
</aside></div></section>
<section class="kd-more"><div class="wrap kd-more-grid"><div class="kd-more-card"><h2>Nichts Passendes dabei?</h2><p>Gerne können Sie uns eine Initiativbewerbung schicken, wenn Sie zurzeit kein passendes Stellenangebot gefunden haben.</p><a class="btn btn-outline" href="https://wisag.concludis.de/candidate/formapply?prj=290208&amp;b=12&amp;oid=0&amp;quelle=0&amp;ie=1&amp;gpid=538P290208" rel="noopener noreferrer" target="_blank">Initiativ bewerben <span class="arrow">↗</span></a></div><div class="kd-more-card"><h2>Mehr über die IC Immobilien Gruppe als Arbeitgeber</h2><p>Was Sie bei uns erwartet und wie der Bewerbungsprozess abläuft, lesen Sie auf unserer Karriereseite.</p><a class="btn btn-outline" href="/karriere/">Zur Karriereseite <span class="arrow">→</span></a></div></div></section>
</main>`;
}
function berlinOffsetFor(date) {
  const zone = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',timeZoneName:'shortOffset'}).formatToParts(new Date(`${date}T12:00:00Z`)).find(part=>part.type==='timeZoneName')?.value || 'GMT+1';
  const amount = Number(zone.replace('GMT','')) || 1;
  return `${amount >= 0?'+':'-'}${String(Math.abs(amount)).padStart(2,'0')}:00`;
}
function schemaFor(job) {
  const url = `${SITE_ORIGIN}/karriere/stellen/${Number(job.id)}/`;
  const positions = scheduleOf(job).toLowerCase();
  const employmentTypes = [];
  if (positions.includes('vollzeit')) employmentTypes.push('FULL_TIME');
  if (positions.includes('teilzeit')) employmentTypes.push('PART_TIME');
  if (positions.includes('minijob')) employmentTypes.push('OTHER');
  const locations = locationsOf(job).map(l => ({ '@type':'Place', address:{'@type':'PostalAddress',addressLocality:l.city,...(l.zip?{postalCode:l.zip}:{}),addressCountry:l.country} }));
  const desc = (job.jobad.containers || []).filter(c => ['company_description','ptask','pquali','pfeature','pclosing'].includes(c.type)).map(c => plainText(c.contenthtml)).join('\n\n');
  const validThrough = /^\d{4}-\d{2}-\d{2}$/.test(job.public_end_date || '') ? `${job.public_end_date}T23:59:59${berlinOffsetFor(job.public_end_date)}` : undefined;
  return {'@context':'https://schema.org','@graph':[
    {'@type':'BreadcrumbList',itemListElement:[{'@type':'ListItem',position:1,name:'Karriere',item:`${SITE_ORIGIN}/karriere/`},{'@type':'ListItem',position:2,name:titleOf(job),item:url}]},
    {'@type':'JobPosting',title:titleOf(job),description:desc,identifier:{'@type':'PropertyValue',name:'Concludis',value:String(job.id)},datePosted:job.public_start_date || job.created_at?.slice(0,10),
      ...(validThrough?{validThrough}:{}),hiringOrganization:{'@type':'Organization',name:job.primary_company.name, sameAs:SITE_ORIGIN, logo:`${SITE_ORIGIN}/assets/brand/ic-immobilien-gruppe.svg`},
      ...(locations.length?{jobLocation: locations.length===1 ? locations[0] : locations}:{}),...(employmentTypes.length ? {employmentType: employmentTypes} : {}),url}
  ]};
}
function scriptJson(obj) { return JSON.stringify(obj).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026'); }
function replaceOnce(content, regex, replacement, description) {
  const match = content.match(regex);
  if (!match) throw new Error(`HTML-Vorlage fehlt: ${description}`);
  return content.replace(regex, replacement);
}
export function renderDetail(job, template) {
  const url = `${SITE_ORIGIN}/karriere/stellen/${Number(job.id)}/`;
  const place = citiesOf(job).join(', ') || 'Deutschland';
  const title = `${titleOf(job)} | Karriere bei IC Immobilien`;
  const description = `${titleOf(job)} bei der IC Immobilien Gruppe in ${place}. Informationen zu Aufgaben, Anforderungen und Bewerbung.`.slice(0,180);
  let html = template;
  html = replaceOnce(html, /<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`, 'title');
  html = replaceOnce(html, /<meta content="[^"]*" name="description">/, `<meta content="${escapeHtml(description)}" name="description">`, 'description');
  html = html.replace(/<link href="[^"]*" rel="canonical">/, `<link href="${escapeHtml(url)}" rel="canonical">`)
    .replace(/<link href="[^"]*" hreflang="de-DE" rel="alternate">/, `<link href="${escapeHtml(url)}" hreflang="de-DE" rel="alternate">`)
    .replace(/<link href="[^"]*" hreflang="x-default" rel="alternate">/, `<link href="${escapeHtml(url)}" hreflang="x-default" rel="alternate">`);
  for (const [property, value] of [['og:title',title],['og:description',description],['og:url',url],['twitter:title',title],['twitter:description',description]]) {
    const marker = property.startsWith('og:') ? 'property' : 'name';
    const re = new RegExp(`<meta content="[^"]*" ${marker}="${property}">`);
    html = replaceOnce(html,re,`<meta content="${escapeHtml(value)}" ${marker}="${property}">`,property);
  }
  html = replaceOnce(html, /<script type="application\/ld\+json">[\s\S]*?<\/script>/,
    `<script type="application/ld+json">${scriptJson(schemaFor(job))}</script>`, 'JobPosting-Schema');
  html = replaceOnce(html, /<!-- CONCLUDIS_DETAIL_MAIN -->/, () => renderMain(job), 'Detailseitenplatzhalter');
  return html;
}
function cityIconSvg() { return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.4"/></svg>'; }
function clockIconSvg() { return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/></svg>'; }
function calendarIconSvg() { return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5.5" width="16" height="14" rx="1.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/></svg>'; }
function renderChipGroup(label, filter, values) {
  const buttons = [''].concat(values).map(v => `<button type="button" class="kj-chip" data-filter="${filter}" data-value="${escapeHtml(v)}" aria-pressed="${v ? 'false' : 'true'}">${escapeHtml(v || 'Alle')}</button>`).join('');
  return `<div class="kj-filter-group" role="group" aria-label="Nach ${label.toLowerCase()} filtern"><span class="kj-filter-label">${label}</span>${buttons}</div>`;
}
export function renderFilters(jobs) {
  const locations = [...new Set(jobs.flatMap(citiesOf))].sort((a,b) => a.localeCompare(b,'de'));
  const fields = [...new Set(jobs.map(fieldOf))].sort((a,b)=>a.localeCompare(b,'de'));
  return `<div class="kj-filter reveal" data-kj-filter hidden>
${renderChipGroup('Standort','ort',locations)}
${renderChipGroup('Berufsfeld','feld',fields)}
<p class="kj-count" aria-live="polite"><b data-kj-count>${jobs.length}</b> ${jobs.length===1?'Stelle':'Stellen'}</p>
</div>`;
}
export function renderList(jobs) {
  const items = jobs.map((job, i) => {
    const place = citiesOf(job).join(', ') || 'Deutschland';
    return `<li class="kj-item" data-orte="${escapeHtml(citiesOf(job).join('|'))}" data-feld="${escapeHtml(fieldOf(job))}">
<a class="kj-row" href="/karriere/stellen/${Number(job.id)}/">
<span class="kj-no" aria-hidden="true">${String(i+1).padStart(2,'0')}</span>
<span class="kj-main"><span class="kj-feld">${escapeHtml(fieldOf(job))}</span><span class="kj-title">${escapeHtml(titleOf(job))}</span><span class="kj-teaser">${escapeHtml(teaserOf(job))}</span></span>
<span class="kj-meta"><span>${cityIconSvg()}${escapeHtml(place)}</span><span>${clockIconSvg()}${escapeHtml(scheduleOf(job))}</span><span>${calendarIconSvg()}Beginn: ${escapeHtml(startOf(job))}</span></span>
<span class="kj-go" aria-hidden="true">→</span></a></li>`;
  }).join('\n');
  return `<ul class="kj-list" data-kj-list>${items}</ul>`;
}
function markerReplace(source, start, end, insert) {
  const a = source.indexOf(start), b = source.indexOf(end);
  if (a < 0 || b < a) throw new Error(`Generator-Markierung fehlt: ${start}`);
  return source.slice(0,a+start.length) + '\n' + insert + '\n' + source.slice(b);
}
export function renderCareer(jobs, template) {
  let html = markerReplace(template,'<!-- CONCLUDIS_FILTER_START -->','<!-- CONCLUDIS_FILTER_END -->',renderFilters(jobs));
  // Anzahl im Hero-Bereich („Offene Stellen“) – nur wenn die Markierung vorhanden ist.
  if (html.includes('<!-- CONCLUDIS_COUNT_START -->')) html = markerReplace(html,'<!-- CONCLUDIS_COUNT_START -->','<!-- CONCLUDIS_COUNT_END -->',String(jobs.length));
  return markerReplace(html,'<!-- CONCLUDIS_LIST_START -->','<!-- CONCLUDIS_LIST_END -->',renderList(jobs));
}
export function renderSitemap(jobs, template) {
  const urls = jobs.map(job => `  <url><loc>${SITE_ORIGIN}/karriere/stellen/${Number(job.id)}/</loc><lastmod>${berlinToday()}</lastmod></url>`).join('\n');
  return markerReplace(template,'<!-- CONCLUDIS_SITEMAP_START -->','<!-- CONCLUDIS_SITEMAP_END -->',urls);
}
async function atomicWrite(file, content) {
  await mkdir(path.dirname(file),{recursive:true});
  const temporary = `${file}.tmp-${process.pid}`;
  await writeFile(temporary, content, 'utf8');
  await rename(temporary, file);
}

export async function publishJobs(jobs, root = PROJECT_ROOT) {
  const publicDir = path.join(root,'public');
  const listPath = path.join(publicDir,'karriere','index.html');
  const templatePath = path.join(root,'templates','concludis-detail.html');
  const sitemapPath = path.join(publicDir,'sitemap.xml');
  const [listTemplate, detailTemplate, sitemapTemplate] = await Promise.all([readFile(listPath,'utf8'),readFile(templatePath,'utf8'),readFile(sitemapPath,'utf8')]);
  const outputs = jobs.map(job => ({id:String(Number(job.id)),html:renderDetail(job,detailTemplate)}));
  const careerHtml = renderCareer(jobs,listTemplate);
  const sitemapXml = renderSitemap(jobs,sitemapTemplate);
  const detailDir = path.join(publicDir,'karriere','stellen');
  // Write pages before pointing the list at them. An error in any render never
  // touches the currently published site.
  for (const output of outputs) await atomicWrite(path.join(detailDir,output.id,'index.html'),output.html);
  await atomicWrite(listPath,careerHtml);
  await atomicWrite(sitemapPath,sitemapXml);
  const allowed = new Set(outputs.map(o=>o.id));
  for (const entry of await readdir(detailDir,{withFileTypes:true})) {
    if (entry.isDirectory() && /^\d+$/.test(entry.name) && !allowed.has(entry.name)) {
      await rm(path.join(detailDir,entry.name),{recursive:true,force:true});
    }
  }
  await atomicWrite(path.join(root,'.concludis-state.json'),JSON.stringify({lastSuccessfulSync:new Date().toISOString(),ids:outputs.map(o=>Number(o.id)),count:jobs.length},null,2)+'\n');
  return outputs.length;
}
