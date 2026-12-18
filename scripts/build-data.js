// Builds the static data the site ships with, from the Nouns contracts:
//   public/data/traits.json  palette, backgrounds, part art, trait names
//   public/data/nouns.json   seed of every Noun ever minted, burned ones flagged
//   public/data/names.json   trait names by number, a small file for AI agents choosing a Noun
//
//   node scripts/build-data.js            (RPC_URL=... to use your own node)
//
// The contracts store art but no names. Names come from the filenames in
// @nouns/assets, which lists traits in the same order as the contract.
// Traits added onchain after that package was published are named in
// scripts/names-extra.json. Anything still unnamed shows as its index.
const fs = require('fs');
const path = require('path');
const { ImageData } = require('@nouns/assets');
const Chain = require('./chain.js');
const EXTRA_NAMES = require('./names-extra.json');

const CATEGORIES = ['background', 'body', 'accessory', 'head', 'glasses'];
const LABELS = { body: 'Body', accessory: 'Accessory', head: 'Head', glasses: 'Glasses' };
const BACKGROUND_NAMES = { d5d7e1: 'cool', e1d7d5: 'warm' };
const ASSET_KEYS = { body: 'bodies', accessory: 'accessories', head: 'heads', glasses: 'glasses' };

function prettify(slug) {
  return slug.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function assetNames(cat) {
  const prefix = cat + '-';
  return ImageData.images[ASSET_KEYS[cat]].map(({ filename }) =>
    (filename.startsWith(prefix) ? filename.slice(prefix.length) : filename).toLowerCase()
  );
}

function buildTraits(snapshot) {
  const t = snapshot.traits;
  const slugs = {};
  const labels = {};
  const report = [];

  slugs.background = t.backgrounds.map(hex => BACKGROUND_NAMES[hex.toLowerCase()] || hex.toLowerCase());
  labels.background = t.backgrounds.map((hex, i) =>
    BACKGROUND_NAMES[hex.toLowerCase()] ? prettify(slugs.background[i]) : '#' + hex.toLowerCase()
  );

  for (const cat of CATEGORIES.slice(1)) {
    const known = assetNames(cat);
    const local = ImageData.images[ASSET_KEYS[cat]].map(i => i.data.slice(2));
    const onchain = t.parts[cat];
    const extra = EXTRA_NAMES[cat] || {};

    // The package and the contract must list traits in the same order. A few
    // parts were redrawn onchain, so allow some differences but not many.
    const shared = Math.min(local.length, onchain.length);
    const identical = local.slice(0, shared).filter((hex, i) => onchain[i] === hex).length;
    if (identical < shared * 0.9) {
      throw new Error(`${cat}: only ${identical}/${shared} onchain parts match @nouns/assets, names would be misaligned`);
    }

    const named = onchain.map((_, i) => known[i] || extra[i] || null);
    slugs[cat] = named.map((n, i) => n || String(i));
    labels[cat] = named.map((n, i) => (n ? prettify(n) : LABELS[cat] + ' ' + i));
    report.push(
      `${cat}: ${onchain.length} onchain, ${named.filter(Boolean).length} named, ` +
      `${shared - identical} redrawn since @nouns/assets, ${named.filter(n => !n).length} unnamed`
    );
  }

  return {
    traits: {
      source: { block: snapshot.block, token: Chain.NOUNS_TOKEN, descriptor: t.descriptor, art: t.art },
      palettes: t.palettes,
      backgrounds: t.backgrounds,
      parts: t.parts,
      counts: CATEGORIES.map(cat => slugs[cat].length),
      slugs,
      labels,
    },
    report,
  };
}

async function build(outDir) {
  const snapshot = await Chain.loadSnapshot();
  const { traits, report } = buildTraits(snapshot);
  const nouns = {
    block: snapshot.block,
    // [id, background, body, accessory, head, glasses]
    nouns: snapshot.nouns.map(n => [n.id, ...n.seed]),
    // IDs that were minted and later burned. They still count as existing.
    burned: snapshot.nouns.filter(n => n.burned).map(n => n.id),
  };

  // One Noun per line, so a new Noun is a one-line diff
  const nounsText =
    `{"block":${nouns.block},"nouns":[\n` +
    nouns.nouns.map(r => JSON.stringify(r)).join(',\n') +
    `\n],"burned":${JSON.stringify(nouns.burned)}}\n`;

  fs.mkdirSync(outDir, { recursive: true });
  const changed = [
    writeIfChanged(path.join(outDir, 'traits.json'), JSON.stringify(traits) + '\n'),
    writeIfChanged(path.join(outDir, 'nouns.json'), nounsText),
    writeIfChanged(path.join(outDir, 'names.json'), namesText(traits)),
  ].some(Boolean);

  const ids = snapshot.nouns.map(n => n.id);
  report.unshift(`block ${snapshot.block}`, `descriptor ${snapshot.traits.descriptor}`, `art ${snapshot.traits.art}`);
  report.push(
    `backgrounds: ${snapshot.traits.backgrounds.join(', ')}`,
    `palette 0: ${snapshot.traits.palettes[0].length} colors`,
    `nouns: ${ids.length} minted, ${nouns.burned.length} of them burned, highest ID ${ids.length ? Math.max(...ids) : 'none'}`
  );
  report.push(changed ? 'data changed' : 'no change since the last snapshot, files left as they were');
  return { traits, nouns, report, changed };
}

// Trait names by number, without the art: what an agent needs to choose a Noun and work out its token ID.
// A trait's number is its position in its list, starting at 0.
function namesText(traits) {
  const names = {
    contract: '0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50',
    chainId: 1,
    tokenId: 'background * 10^12 + body * 10^9 + accessory * 10^6 + head * 10^3 + glasses',
    counts: Object.fromEntries(CATEGORIES.map((cat, i) => [cat, traits.counts[i]])),
    traits: Object.fromEntries(CATEGORIES.map(cat => [cat, traits.slugs[cat]])),
  };
  return JSON.stringify(names, null, 1) + '\n';
}

// Every pull reads a newer block. If that is the only difference, keep the
// file as it is so a daily run only produces a diff when the data moved.
function withoutBlock(text) {
  const data = JSON.parse(text);
  delete data.block;
  if (data.source) delete data.source.block;
  return JSON.stringify(data);
}

function writeIfChanged(file, text) {
  if (fs.existsSync(file)) {
    try {
      if (withoutBlock(fs.readFileSync(file, 'utf8')) === withoutBlock(text)) return false;
    } catch (e) {
      // Unreadable old file: overwrite it
    }
  }
  fs.writeFileSync(file, text);
  return true;
}

module.exports = { build, buildTraits, namesText, CATEGORIES };

if (require.main === module) {
  build(path.join(__dirname, '../public/data'))
    .then(({ report }) => console.log(report.join('\n')))
    .catch(e => {
      console.error(e.message);
      process.exit(1);
    });
}
