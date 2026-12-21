// CI only: installs the Microsoft Store package the way the Store does, starts it, checks that
// it runs inside Windows' app container rules and keeps its data in the package's own folder,
// then uninstalls it. The package is unsigned (the Store signs it), so a copy is signed with
// a throw-away certificate that this machine is told to trust — which is why it runs only on
// the build server.
// Usage: node test/store-test.mjs dist/BoniPDF-Store-X.Y.Z.msix
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'win32' || !process.env.GITHUB_ACTIONS) {
  console.log('skip - runs on the build server only');
  process.exit(0);
}
const pkg = path.resolve(process.argv[2]);
const NAME = 'Bonifatus.BoniPDF';
const FAMILY = 'Bonifatus.BoniPDF_d1qeh94jwjyq6';
const PUBLISHER = 'CN=C5C4F8C4-92B6-4E8A-A479-D8B0B3F05014';
const ROOT = path.join(process.env.LOCALAPPDATA, 'Packages', FAMILY);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-store-'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Windows PowerShell finds its own modules only when it doesn't inherit another PowerShell's path.
const psEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
function ps(script) {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `$ErrorActionPreference='Stop'; Import-Module Microsoft.PowerShell.Security; ${script}`], { encoding: 'utf8', env: psEnv });
  if (r.status !== 0) throw new Error(`${script}\n${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}
async function until(what, fn, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const r = fn();
    if (r) return r;
  }
  throw new Error(`timed out: ${what}`);
}
function findLog() {
  if (!fs.existsSync(ROOT)) return null;
  const hit = fs.readdirSync(ROOT, { recursive: true }).find((f) => path.basename(String(f)) === 'pdfbot.log');
  return hit ? path.join(ROOT, String(hit)) : null;
}
const running = () => /BoniPDF\.exe/i.test(spawnSync('tasklist', ['/FI', 'IMAGENAME eq BoniPDF.exe'], { encoding: 'utf8' }).stdout);

try {
  const signed = path.join(TMP, 'signed.msix');
  fs.copyFileSync(pkg, signed);
  const kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
  const signtool = fs.readdirSync(kits).sort().reverse().map((v) => path.join(kits, v, 'x64', 'signtool.exe')).find((f) => fs.existsSync(f));
  const cer = path.join(TMP, 'test.cer');
  const thumb = ps(`$c = New-SelfSignedCertificate -Type Custom -Subject '${PUBLISHER}' -KeyUsage DigitalSignature -CertStoreLocation Cert:\\CurrentUser\\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3','2.5.29.19={text}'); Export-Certificate -Cert $c -FilePath '${cer}' | Out-Null; Import-Certificate -FilePath '${cer}' -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople | Out-Null; $c.Thumbprint`);
  const s = spawnSync(signtool, ['sign', '/fd', 'SHA256', '/sha1', thumb, signed], { encoding: 'utf8' });
  assert.equal(s.status, 0, s.stdout + s.stderr);

  ps(`Add-AppxPackage -Path '${signed}'`);
  const info = JSON.parse(ps(`Get-AppxPackage ${NAME} | Select-Object PackageFamilyName,Version,InstallLocation | ConvertTo-Json`));
  assert.equal(info.PackageFamilyName, FAMILY);
  console.log(`  ok - installed ${info.PackageFamilyName} ${info.Version}`);

  spawnSync('explorer.exe', [`shell:AppsFolder\\${FAMILY}!BoniPDF`]);
  await until('BoniPDF.exe running', running);
  const log = await until('log written in the package data folder', () => {
    const f = findLog();
    return f && fs.readFileSync(f, 'utf8').includes('started') ? f : null;
  });
  console.log(`  ok - started from the Start menu entry; data kept in ${path.relative(ROOT, path.dirname(log))}`);
  await sleep(8000);
  assert.ok(running(), 'BoniPDF closed by itself shortly after starting');
  const text = fs.readFileSync(log, 'utf8');
  assert.ok(!/ FATAL /.test(text), text.slice(-3000));
  console.log('  ok - still running after 8 seconds, no fatal errors in its log');
  assert.ok(!fs.existsSync(path.join(process.env.APPDATA, 'BoniPDF', 'pdfbot.log')), 'the Store version must keep its data in the package folder');

  spawnSync('taskkill', ['/IM', 'BoniPDF.exe', '/T', '/F']);
  await sleep(2000);
  ps(`Get-AppxPackage ${NAME} | Remove-AppxPackage`);
  await until('data removed', () => !fs.existsSync(ROOT), 30000);
  console.log("  ok - uninstalling removes the app and its data");
  console.log('\nStore package checks passed.');
} catch (e) {
  console.error(e);
  const f = findLog();
  if (f) console.error(fs.readFileSync(f, 'utf8').slice(-4000));
  process.exitCode = 1;
} finally {
  spawnSync('taskkill', ['/IM', 'BoniPDF.exe', '/T', '/F']);
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 });
}
