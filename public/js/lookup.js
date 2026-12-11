// Noun existence checker: looks up a seed against every Noun ever minted (nouns.json)

(function () {
  const CATEGORIES = ['background', 'body', 'accessory', 'head', 'glasses'];

  let traitsData = null;
  let comboMap = null;
  let burnedIds = new Set();

  function makeComboKey(seed) {
    return seed.join(':');
  }

  // rows are [id, background, body, accessory, head, glasses]
  function buildComboMap(rows) {
    const map = {};
    for (const [id, ...seed] of rows) {
      const key = makeComboKey(seed);
      // Keep the lowest ID if two Nouns ever share a seed
      if (map[key] === undefined || id < map[key]) map[key] = id;
    }
    return map;
  }

  async function initLookup() {
    if (comboMap) return;
    const [nounsRes, traitsRes] = await Promise.all([
      fetch('/data/nouns.json').then(r => r.json()),
      fetch('/data/traits.json').then(r => r.json()),
    ]);
    comboMap = buildComboMap(nounsRes.nouns);
    burnedIds = new Set(nounsRes.burned || []);
    traitsData = traitsRes;
  }

  function getTraitsData() {
    return traitsData;
  }

  function setComboMap(map) {
    comboMap = map;
  }

  // Returns the Noun ID with this exact seed, or null
  function checkExists(seed) {
    if (!comboMap) return null;
    const id = comboMap[makeComboKey(seed)];
    return id !== undefined ? id : null;
  }

  // Burned Nouns were minted, so their combinations still count as existing
  function isBurned(id) {
    return burnedIds.has(id);
  }

  const api = { CATEGORIES, initLookup, getTraitsData, checkExists, isBurned, buildComboMap, setComboMap, makeComboKey };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.NounLookup = api;
})();
