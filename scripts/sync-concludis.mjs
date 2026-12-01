#!/usr/bin/env node
import { open, stat, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { collectJobs, publishJobs, configuration, PROJECT_ROOT } from './concludis-lib.mjs';

// Prevent concurrent 15-minute cron executions from racing to publish.
const lockFile = path.join(PROJECT_ROOT,'.concludis-sync.lock');
const emptyMarker = path.join(PROJECT_ROOT,'.concludis-empty-pending.json');
let lock;
try {
  try { lock = await open(lockFile,'wx',0o600); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const age = Date.now() - (await stat(lockFile)).mtimeMs;
    if (age < 60 * 60 * 1000) throw new Error('Ein anderer Sync läuft bereits (Lock-Datei).');
    // Abandoned lock from a crashed process; next run can acquire it.
    await rm(lockFile,{force:true});
    lock = await open(lockFile,'wx',0o600);
  }
  const cfg = configuration();
  const jobs = await collectJobs(cfg);
  if (!jobs.length && !cfg.allowEmpty) {
    let pending;
    try { pending = JSON.parse(await readFile(emptyMarker,'utf8')); } catch {}
    const elapsed = pending?.firstObserved ? Date.now() - new Date(pending.firstObserved).getTime() : 0;
    if (!pending || !Number.isFinite(elapsed) || elapsed < 10 * 60 * 1000) {
      if (!pending || !Number.isFinite(elapsed)) await writeFile(emptyMarker,JSON.stringify({firstObserved:new Date().toISOString()})+'\n',{mode:0o600});
      throw new Error('0 IC-Stellen gefunden: warte auf einen zweiten bestätigenden 15-Minuten-Sync, bevor die Liste geleert wird.');
    }
  }
  const amount = await publishJobs(jobs);
  await rm(emptyMarker,{force:true});
  console.log(`[Concludis] Erfolgreich synchronisiert: ${amount} IC-Stellen. ${new Date().toISOString()}`);
} catch (error) {
  // Errors deliberately omit tokens, usernames, passwords and response bodies.
  console.error(`[Concludis] Synchronisierung fehlgeschlagen: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (lock) { await lock.close(); await rm(lockFile,{force:true}); }
}
