// Tests for reading forwarded booking confirmations (supabase/functions/trip-mail/parse.ts).
// Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  htmlToText, cleanSubject, findDates, findRef, findFlights, findKind, itemKind, readConfirmation,
  imageSize, pickAttachments,
} from '../supabase/functions/trip-mail/parse.ts';

const trip = { starts_on: '2027-04-08', ends_on: '2027-04-28' };
const items = [
  { id: 'land', day: '2027-04-08', at: '19:45', title: 'Landing at Narita', place: 'Narita International Airport' },
  { id: 'hotel1', day: '2027-04-08', at: null, title: 'Hotel: EN The HOUSE Asakusa Nitenmon (until 11 Apr)', place: 'EN The HOUSE Asakusa Nitenmon, Asakusa, Tokyo' },
  { id: 'train1', day: '2027-04-08', at: null, title: 'Train to the hotel', place: null },
  { id: 'ship', day: '2027-04-11', at: null, title: 'Board the Westerdam (Holland America)', place: 'Tokyo International Cruise Terminal, Tokyo' },
  { id: 'hotel2', day: '2027-04-25', at: null, title: 'Hotel: MIMARU SUITES Kyoto Central', place: 'MIMARU SUITES Kyoto Central, Kyoto' },
  { id: 'train2', day: '2027-04-25', at: null, title: 'Train from Shinagawa to Kyoto', place: 'Shinagawa Station, Tokyo' },
  { id: 'hotel3', day: '2027-04-27', at: null, title: 'Hotel: WAQOO Naritasan Monzen', place: 'WAQOO Naritasan Monzen, Narita' },
  { id: 'train3', day: '2027-04-27', at: null, title: 'Train from Kyoto to Tokyo', place: 'Kyoto Station, Kyoto' },
  { id: 'fly-home', day: '2027-04-28', at: null, title: 'Flight from Narita to Abu Dhabi', place: 'Narita International Airport' },
  { id: 'idea', day: null, at: null, title: 'Ghibli Museum', place: 'Mitaka' },
];

test('htmlToText keeps the words and line breaks, drops tags and styles', () => {
  const t = htmlToText('<html><head><style>p{color:red}</style></head><body><p>Check-in:&nbsp;<b>8 Apr 2027</b></p><table><tr><td>Booking number</td><td>4821-339</td></tr></table>&amp; more &#26085;</body></html>');
  assert.match(t, /Check-in: 8 Apr 2027/);
  assert.match(t, /Booking number \t? ?4821-339/);
  assert.match(t, /& more 日/);
  assert.doesNotMatch(t, /color:red|<b>/);
});

test('cleanSubject drops Fwd: and Re: prefixes', () => {
  assert.equal(cleanSubject('Fwd: Fw: Your booking is confirmed'), 'Your booking is confirmed');
  assert.equal(cleanSubject('הועבר: אישור הזמנה'), 'אישור הזמנה');
});

test('findDates reads common formats, in order, inside the trip', () => {
  assert.deepEqual(findDates('Check-in Thu, 08 Apr 2027 · Check-out Sun, 11 Apr 2027', trip), ['2027-04-08', '2027-04-11']);
  assert.deepEqual(findDates('Departs April 25, 2027 at 10:03', trip), ['2027-04-25']);
  assert.deepEqual(findDates('乗車日 2027年4月25日 / 2027/04/27', trip), ['2027-04-25', '2027-04-27']);
  assert.deepEqual(findDates('תאריך הגעה: 8 באפריל 2027', trip), ['2027-04-08']);
  assert.deepEqual(findDates('Date 08/04/2027 and 27.04.27', trip), ['2027-04-08', '2027-04-27']);
  // Month first only when the day-first reading isn't in the trip (a US site).
  assert.deepEqual(findDates('Date 04/25/2027', trip), ['2027-04-25']);
  // No year: the trip's year. A time right after the month isn't a year.
  assert.deepEqual(findDates('Sun 25 Apr 19:45', trip), ['2027-04-25']);
  // Dates far outside the trip (a booking date, a footer) are left out.
  assert.deepEqual(findDates('Booked on 3 December 2026. Stay: 25 Apr 2027', trip), ['2027-04-25']);
  assert.deepEqual(findDates('2027-04-08 again 8 Apr 2027', trip), ['2027-04-08']);
});

test('findRef finds the booking number after its label', () => {
  assert.equal(findRef('Your booking reference: XK7Q2P. Thank you'), 'XK7Q2P');
  assert.equal(findRef('Confirmation number: 4821339902'), '4821339902');
  assert.equal(findRef('Booking number is 1234-5678'), '1234-5678');
  assert.equal(findRef('PNR ABCDEF'), 'ABCDEF');
  assert.equal(findRef('מספר הזמנה: 7765123'), '7765123');
  assert.equal(findRef('予約番号：E12345'), 'E12345');
  assert.equal(findRef('Your confirmation number below'), null);
  assert.equal(findRef('Booking reference: details'), null);
});

test('findFlights finds flight numbers only among flight words', () => {
  assert.deepEqual(findFlights('Flight EY 871 departs 22:10, arrives NRT. Flight EY878 on 28 Apr'), ['EY871', 'EY878']);
  assert.deepEqual(findFlights('Room 12 on floor AB 34'), []);
});

test('findKind tells flights, hotels, trains and cruises apart', () => {
  assert.equal(findKind('Your flight to Tokyo', 'E-ticket receipt. Departure 22:10. Baggage 2x23kg'), 'flight');
  assert.equal(findKind('Booking confirmation - EN The HOUSE Asakusa', 'Check-in 8 Apr, check-out 11 Apr, 1 room, 3 nights'), 'hotel');
  assert.equal(findKind('予約確認 新幹線', 'Smart EX seat reservation, car no 7, platform 14'), 'train');
  assert.equal(findKind('Your Holland America cruise', 'Embarkation in Tokyo, stateroom 4127'), 'cruise');
  assert.equal(findKind('Hello', 'nothing here'), 'other');
});

test('itemKind reads the plan item', () => {
  assert.equal(itemKind(items[0]), 'flight');
  assert.equal(itemKind(items[1]), 'hotel');
  assert.equal(itemKind(items[5]), 'train');
  assert.equal(itemKind(items[3]), 'cruise');
  assert.equal(itemKind(items[9]), null);
});

test('a hotel confirmation goes on its hotel', () => {
  const r = readConfirmation({
    subject: 'Fwd: Your booking at EN The HOUSE Asakusa Nitenmon is confirmed',
    text: 'Booking number: 4821339902\nCheck-in Thursday, 8 April 2027 from 15:00\nCheck-out Sunday, 11 April 2027 until 10:00\n1 room, 3 nights, 4 guests',
  }, trip, items);
  assert.equal(r.kind, 'hotel');
  assert.equal(r.booking_ref, '4821339902');
  assert.deepEqual(r.dates, ['2027-04-08', '2027-04-11']);
  assert.equal(r.plan_id, 'hotel1');
});

test('a second hotel goes on its own day, not the first', () => {
  const r = readConfirmation({
    subject: 'Reservation confirmed: MIMARU SUITES Kyoto Central',
    text: 'Confirmation number: 77812345. Check-in: 2027/04/25  Check-out: 2027/04/27. Room: Suite',
  }, trip, items);
  assert.equal(r.plan_id, 'hotel2');
});

test('a round trip flight goes on the first leg and names the other', () => {
  const r = readConfirmation({
    subject: 'Your e-ticket receipt',
    text: 'Booking reference: XK7Q2P\nFlight EY 871 Tel Aviv (TLV) - Abu Dhabi, 7 Apr 2027\nFlight EY 878 Abu Dhabi - Tokyo Narita (NRT) departs 08 Apr 2027, arrives 19:45\nFlight EY 879 Tokyo Narita - Abu Dhabi, 28 Apr 2027',
  }, trip, items);
  assert.equal(r.kind, 'flight');
  assert.equal(r.booking_ref, 'XK7Q2P');
  assert.ok(r.flights.includes('EY878'));
  assert.equal(r.plan_id, 'land');
  assert.match(r.note, /Flight from Narita to Abu Dhabi/);
});

test('a train ticket on a day with two trains is placed by its stations', () => {
  const r = readConfirmation({
    subject: 'Smart EX reservation completed',
    text: '予約番号: E98765\nShinkansen Nozomi 23, 2027年4月25日 Shinagawa 10:03 → Kyoto 12:14, car no 7, seat 5A',
  }, trip, items);
  assert.equal(r.kind, 'train');
  assert.equal(r.booking_ref, 'E98765');
  assert.equal(r.plan_id, 'train2');
});

test('an email it can\u2019t place stays unplaced, with the reason', () => {
  const r = readConfirmation({ subject: 'Your receipt', text: 'Thanks for your order. Total ¥3,000.' }, trip, items);
  assert.equal(r.plan_id, null);
  assert.ok(r.note);
});

test('imageSize reads PNG, GIF and JPEG headers', () => {
  const png = new Uint8Array(32);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  new DataView(png.buffer).setUint32(16, 300);
  new DataView(png.buffer).setUint32(20, 296);
  assert.deepEqual(imageSize(png), { w: 300, h: 296 });
  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0x20, 0x00, 0, 0]);
  assert.deepEqual(imageSize(gif), { w: 320, h: 32 });
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0x90, 0, 0, 0]);
  assert.deepEqual(imageSize(jpg), { w: 400, h: 300 });
});

test('pickAttachments keeps PDFs and QR-like pictures, drops logos', () => {
  const png = (w, h) => {
    const b = new Uint8Array(400);
    b.set([0x89, 0x50, 0x4e, 0x47]);
    new DataView(b.buffer).setUint32(16, w);
    new DataView(b.buffer).setUint32(20, h);
    return b;
  };
  const kept = pickAttachments([
    { name: 'ticket.pdf', mime: 'application/pdf', bytes: new Uint8Array(5000), inline: false },
    { name: 'logo.png', mime: 'image/png', bytes: png(600, 120), inline: true },
    { name: 'image001.png', mime: 'image/png', bytes: png(250, 250), inline: true },
    { name: 'photo.png', mime: 'image/png', bytes: png(1200, 800), inline: false },
    { name: 'calendar.ics', mime: 'text/calendar', bytes: new Uint8Array(900), inline: false },
    { name: 'invoice.pdf', mime: 'application/octet-stream', bytes: new Uint8Array(900), inline: false },
  ]);
  assert.deepEqual(kept.map((k) => [k.name, k.mime, k.show_as]), [
    ['ticket.pdf', 'application/pdf', 'doc'],
    ['image001.png', 'image/png', 'pass'],
    ['photo.png', 'image/png', 'doc'],
    ['invoice.pdf', 'application/pdf', 'doc'],
  ]);
});

// Text as unpdf takes it out of Booking.com-style PDFs (made with reportlab and
// LibreOffice for the test): English, and Hebrew with its spaces gone.
const FWD_BODY = '---------- Forwarded message ---------\nFrom: Eyal <someone@example.com>\nSubject: Booking #5136467506\n\nSee attached.';
const EN_PDF = 'EN The HOUSE Asakusa Nitenmon\nBooking confirmation\nBooking number: 5136467506 PIN code: 1234\nCHECK-IN\nThursday 8 April 2027\nfrom 15:00\nCHECK-OUT\nSunday 11 April 2027\nuntil 10:00\nRooms 1 Nights 3\nAddress: 2-6-3 Asakusa, Taito-ku, Tokyo';
const HE_PDF = "MIMARU SUITES Kyoto Central\nאישור הזמנה\nמספר הזמנה:5136467506\nצ'ק-אין: יום ראשון,25באפריל2027החל מ-15:00\nצ'ק-אאוט: יום שלישי,27באפריל2027עד11:00\nחדר אחד,2לילות,4אורחים";

test('a forwarded Booking.com email with its details only in the PDF', () => {
  const bodyOnly = readConfirmation({ subject: 'Fwd: Booking #5136467506', text: FWD_BODY }, trip, items);
  assert.equal(bodyOnly.plan_id, null); // what happened with the first real one
  const r = readConfirmation({ subject: 'Fwd: Booking #5136467506', text: `${FWD_BODY}\n\n${EN_PDF}` }, trip, items);
  assert.equal(r.kind, 'hotel');
  assert.deepEqual(r.dates, ['2027-04-08', '2027-04-11']);
  assert.equal(r.booking_ref, '5136467506');
  assert.equal(r.plan_id, 'hotel1');
});

test('a Hebrew Booking.com PDF, words run together', () => {
  const r = readConfirmation({ subject: 'Booking #5136467506', text: `${FWD_BODY}\n\n${HE_PDF}` }, trip, items);
  assert.equal(r.kind, 'hotel');
  assert.deepEqual(r.dates, ['2027-04-25', '2027-04-27']);
  assert.equal(r.plan_id, 'hotel2');
});

test('Hebrew dates that came out of a PDF backwards', () => {
  assert.deepEqual(findDates('ןיא-ק\'צ 2027 לירפאב 25', trip), ['2027-04-25']);
  assert.deepEqual(findDates('לירפאב8', trip), ['2027-04-08']);
});
