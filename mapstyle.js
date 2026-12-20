// English labels for the trip map's base map (tripmap.js).
//
// The base map is drawn from OpenStreetMap vector tiles served free, with no key, by
// VersaTiles (tiles.versatiles.org). Those tiles carry each place's local name
// ("name", in Japan written in Japanese) and, where OpenStreetMap has one, its English
// name ("name_en"). englishLabels() rewrites a map style so every label shows the
// English name when there is one and the local name otherwise.
//
// Nothing here touches the page, so it can be tested with plain Node (tests/).

export const STYLE_URL = 'https://tiles.versatiles.org/assets/styles/colorful/style.json';

// English first, then the local name (a new array each time, so no two labels share one).
const english = () => ['coalesce', ['get', 'name_en'], ['get', 'name']];

// Name fields that a style may read for a label, in any language.
const NAME_FIELD = /^name(_[a-z]{2,3})?$/;

function rewrite(value) {
  if (typeof value === 'string') {
    // A label written as a template, like "{name}" or "{name_de}".
    const m = value.match(/^\{(name(?:_[a-z]{2,3})?)\}$/);
    return m ? english() : value;
  }
  if (!Array.isArray(value)) return value;
  if (value.length === 2 && value[0] === 'get' && typeof value[1] === 'string' && NAME_FIELD.test(value[1])) {
    return english();
  }
  return value.map(rewrite);
}

// A copy of the style whose labels prefer English names. Layers without text stay as they are.
export function englishLabels(style) {
  const copy = JSON.parse(JSON.stringify(style));
  for (const layer of copy.layers || []) {
    const field = layer.layout?.['text-field'];
    if (field !== undefined) layer.layout['text-field'] = rewrite(field);
  }
  return copy;
}
