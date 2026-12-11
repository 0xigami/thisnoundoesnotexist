// Random Noun generator
// Mirrors NounsSeeder: every trait is picked uniformly from what the
// descriptor holds. Re-rolls until the seed is not an existing Noun.

(function () {
  function randomInt(max) {
    return Math.floor(Math.random() * max);
  }

  // counts = [backgrounds, bodies, accessories, heads, glasses]
  // exists(seed) returns a Noun ID or null
  function generateRandomNoun(counts, exists, maxAttempts = 100) {
    let seed;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      seed = counts.map(randomInt);
      if (exists(seed) === null) break;
    }
    return seed;
  }

  const api = { generateRandomNoun };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.NounGenerator = api;
})();
