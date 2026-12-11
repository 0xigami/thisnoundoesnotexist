// SVG renderer for Noun trait compositing
// Decodes the run-length encoded 32x32 parts stored in NounsArt and stacks
// them the same way the onchain SVGRenderer does.

(function () {
  const NOUN_SIZE = 32;
  const PART_ORDER = ['body', 'accessory', 'head', 'glasses'];

  // image = paletteIndex, top, right, bottom, left, then (length, colorIndex) pairs
  function decodeImage(hex) {
    const b = [];
    for (let i = 0; i < hex.length; i += 2) b.push(parseInt(hex.substr(i, 2), 16));
    const runs = [];
    for (let i = 5; i + 1 < b.length; i += 2) runs.push([b[i], b[i + 1]]);
    return { paletteIndex: b[0], top: b[1], right: b[2], bottom: b[3], left: b[4], runs };
  }

  // Calls draw(x, y, width, colorHex) for every visible run of one part
  function walkImage(hex, palettes, draw) {
    const img = decodeImage(hex);
    const palette = palettes[img.paletteIndex] || palettes[0];
    let x = img.left;
    let y = img.top;
    for (const [runLength, colorIndex] of img.runs) {
      let length = runLength;
      while (length > 0) {
        const w = Math.min(length, img.right - x);
        if (w <= 0) return;
        // Color 0 is transparent
        if (colorIndex !== 0) draw(x, y, w, palette[colorIndex]);
        x += w;
        if (x === img.right) {
          x = img.left;
          y++;
        }
        length -= w;
      }
    }
  }

  // seed = [background, body, accessory, head, glasses]
  function seedParts(traitsData, seed) {
    return PART_ORDER.map((cat, i) => traitsData.parts[cat][seed[i + 1]]).filter(Boolean);
  }

  // Flat 32x32 grid of color hex strings, background included
  function nounPixels(traitsData, seed) {
    const px = new Array(NOUN_SIZE * NOUN_SIZE).fill(traitsData.backgrounds[seed[0]]);
    for (const hex of seedParts(traitsData, seed)) {
      walkImage(hex, traitsData.palettes, (x, y, w, color) => {
        for (let i = 0; i < w; i++) px[y * NOUN_SIZE + x + i] = color;
      });
    }
    return px;
  }

  // One part on its own, as a flat 32x32 grid. null where the part draws nothing.
  function partPixels(traitsData, category, index) {
    const px = new Array(NOUN_SIZE * NOUN_SIZE).fill(null);
    walkImage(traitsData.parts[category][index], traitsData.palettes, (x, y, w, color) => {
      for (let i = 0; i < w; i++) px[y * NOUN_SIZE + x + i] = color;
    });
    return px;
  }

  function renderNoun(traitsData, seed) {
    let rects = '';
    for (const hex of seedParts(traitsData, seed)) {
      walkImage(hex, traitsData.palettes, (x, y, w, color) => {
        rects += `<rect x="${x}" y="${y}" width="${w}" height="1" fill="#${color}"/>`;
      });
    }
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${NOUN_SIZE} ${NOUN_SIZE}" shape-rendering="crispEdges">` +
      `<rect width="100%" height="100%" fill="#${traitsData.backgrounds[seed[0]]}"/>` +
      rects +
      '</svg>'
    );
  }

  const api = { renderNoun, nounPixels, partPixels, decodeImage, NOUN_SIZE, PART_ORDER };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.NounRenderer = api;
})();
