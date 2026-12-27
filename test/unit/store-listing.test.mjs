import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseListing, applyListing } = require('../../scripts/store-listing.js');
const { version } = require('../../package.json');
const md = fs.readFileSync(new URL('../../store/listing.md', import.meta.url), 'utf8');

test('store/listing.md is complete for this version and within the Store limits', () => {
  const l = parseListing(md, version);
  assert.match(l.description, /^BoniPDF/);
  assert.ok(l.features.every((f) => !f.startsWith('-')));
  assert.match(l.notes, /^No account/);
  assert.equal(l.privacyPolicy, 'https://bonitool.com/privacy/bonipdf');
  assert.equal(l.websiteUrl, 'https://bonitool.com');
  assert.equal(l.supportContact, 'https://bonitool.com/imprint');
  assert.ok(!l.releaseNotes.includes(`${version}:`));
  assert.throws(() => parseListing(md, '99.0.0'), /nothing for 99/);
});

test('only the English listing and the tester notes of a draft change', () => {
  const draft = { listings: { 'en-us': { baseListing: { title: 'BoniPDF', images: [1] } }, de: { baseListing: { description: 'x' } } } };
  assert.deepEqual(applyListing(draft, parseListing(md, version)), ['en-us']);
  assert.deepEqual(draft.listings['en-us'].baseListing.images, [1]);
  assert.equal(draft.listings.de.baseListing.description, 'x');
  assert.match(draft.notesForCertification, /No account/);
});
