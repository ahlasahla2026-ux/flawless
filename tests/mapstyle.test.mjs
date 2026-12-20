// Tests for mapstyle.js (English labels on the trip map). Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { englishLabels } from '../mapstyle.js';

const ENGLISH = ['coalesce', ['get', 'name_en'], ['get', 'name']];

test('a plain name label becomes English-first', () => {
  const style = { layers: [{ id: 'place', type: 'symbol', layout: { 'text-field': '{name}' } }] };
  assert.deepEqual(englishLabels(style).layers[0].layout['text-field'], ENGLISH);
});

test('name lookups inside expressions are replaced, other parts kept', () => {
  const field = ['format', ['coalesce', ['get', 'name_de'], ['get', 'name']], {}, '\n', {}, ['get', 'ref'], { 'font-scale': 0.8 }];
  const out = englishLabels({ layers: [{ id: 'poi', layout: { 'text-field': field } }] }).layers[0].layout['text-field'];
  assert.deepEqual(out, ['format', ['coalesce', ENGLISH, ENGLISH], {}, '\n', {}, ['get', 'ref'], { 'font-scale': 0.8 }]);
});

test('layers without text and non-name fields are left alone', () => {
  const style = {
    version: 8,
    layers: [
      { id: 'water', type: 'fill', paint: { 'fill-color': '#9cf' } },
      { id: 'road-ref', type: 'symbol', layout: { 'text-field': ['get', 'ref'] } },
      { id: 'house', type: 'symbol', layout: { 'text-field': '{housenumber}' } },
    ],
  };
  const out = englishLabels(style);
  assert.deepEqual(out, style);
});

test('the original style is not changed', () => {
  const style = { layers: [{ id: 'place', layout: { 'text-field': ['get', 'name'] } }] };
  englishLabels(style);
  assert.deepEqual(style.layers[0].layout['text-field'], ['get', 'name']);
});
