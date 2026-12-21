import test from 'node:test';
import assert from 'node:assert/strict';
import { shareBody } from '../share.js';

test('a shared PDF goes to trip-mail like an email', async () => {
  const pdf = new File([new Uint8Array([37, 80, 68, 70])], 'confirmation.pdf', { type: 'application/pdf' });
  const body = await shareBody('trip-1', { title: 'Your booking', text: 'See attached', url: '', files: [pdf] });
  assert.equal(body.action, 'share');
  assert.equal(body.trip_id, 'trip-1');
  assert.equal(body.Subject, 'Your booking');
  assert.match(body.TextBody, /See attached/);
  assert.equal(body.Attachments.length, 1);
  assert.equal(body.Attachments[0].Name, 'confirmation.pdf');
  assert.equal(body.Attachments[0].ContentType, 'application/pdf');
  assert.equal(Buffer.from(body.Attachments[0].Content, 'base64').toString(), '%PDF');
});

test('shared text alone still makes a subject', async () => {
  const body = await shareBody('t', { title: '', text: 'Flight LY77 departs 23:45', url: 'https://example.com/x', files: [] });
  assert.ok(body.Subject.length > 0);
  assert.match(body.TextBody, /LY77/);
  assert.match(body.TextBody, /example\.com/);
  assert.deepEqual(body.Attachments, []);
});
