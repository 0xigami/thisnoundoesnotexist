// Test suite. Runs the build script and the site's own scripts in Node
// against a mock chain.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { id: keccakId } = require('ethers');
const { ImageData } = require('@nouns/assets');
const { createMockChain } = require('./mock-chain');

const js = name => path.join(__dirname, '../public/js', name);
const Chain = require('./chain.js');
const { build } = require('./build-data.js');
const Renderer = require(js('renderer.js'));
const Lookup = require(js('lookup.js'));
const Generator = require(js('generator.js'));
const Claim = require(js('claim.js'));

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    console.log('FAIL ' + name);
    console.error(e);
    process.exitCode = 1;
  }
}

// Route the site's fetch calls into the mock chain
function installFetch(chain, { deadUrls = [] } = {}) {
  const seen = [];
  global.fetch = async (url, init) => {
    seen.push(url);
    if (deadUrls.includes(url)) return { ok: false, status: 503, json: async () => ({}) };
    const res = chain.handle(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => res };
  };
  return seen;
}

// Independent reference renderer: a literal port of SVGRenderer.sol's loop,
// working on @nouns/assets data directly (not through chain.js)
function referencePixels(seed) {
  const px = new Array(32 * 32).fill(ImageData.bgcolors[seed[0]]);
  const parts = [
    ImageData.images.bodies[seed[1]],
    ImageData.images.accessories[seed[2]],
    ImageData.images.heads[seed[3]],
    ImageData.images.glasses[seed[4]],
  ];
  for (const part of parts) {
    const buf = Buffer.from(part.data.slice(2), 'hex');
    const top = buf[1], right = buf[2], left = buf[4];
    let cx = left, cy = top;
    for (let i = 5; i < buf.length; i += 2) {
      let drawLength = buf[i];
      const colorIndex = buf[i + 1];
      const rectLength = () => {
        const remaining = right - cx;
        return drawLength > remaining ? remaining : drawLength;
      };
      let length = rectLength();
      while (length > 0) {
        if (colorIndex !== 0) {
          for (let k = 0; k < length; k++) px[cy * 32 + cx + k] = ImageData.palette[colorIndex];
        }
        cx += length;
        if (cx === right) { cx = left; cy += 1; }
        drawLength -= length;
        length = rectLength();
      }
    }
  }
  return px;
}

(async () => {
  const chain = createMockChain();
  const truth = chain.truth;
  installFetch(chain);

  await test('selectors match the contract signatures', () => {
    const sigs = {
      descriptor: 'descriptor()', totalSupply: 'totalSupply()', tokenByIndex: 'tokenByIndex(uint256)',
      seeds: 'seeds(uint256)', art: 'art()', palettes: 'palettes(uint8)', backgrounds: 'backgrounds(uint256)',
      getBodiesTrait: 'getBodiesTrait()', getAccessoriesTrait: 'getAccessoriesTrait()',
      getHeadsTrait: 'getHeadsTrait()', getGlassesTrait: 'getGlassesTrait()',
      aggregate3: 'aggregate3((address,bool,bytes)[])',
    };
    assert.deepStrictEqual(Object.keys(Chain.SEL).sort(), Object.keys(sigs).sort());
    for (const [k, sig] of Object.entries(sigs)) assert.strictEqual(Chain.SEL[k], keccakId(sig).slice(2, 10), k);
  });

  let traits, nouns, snapshot;
  await test('loadSnapshot reads palette, backgrounds and all art from the contracts', async () => {
    snapshot = await Chain.loadSnapshot();
    traits = snapshot.traits;
    nouns = snapshot.nouns;
    assert.strictEqual(snapshot.block, chain.block);
    assert.deepStrictEqual(traits.backgrounds, truth.backgrounds);
    assert.deepStrictEqual(traits.palettes[0], truth.palette);
    const map = { body: 'bodies', accessory: 'accessories', head: 'heads', glasses: 'glasses' };
    for (const [cat, key] of Object.entries(map)) {
      assert.deepStrictEqual(traits.parts[cat], truth.images[key].map(i => i.data.slice(2)), cat);
    }
    // The mock spreads each trait over several storage pages
    assert.ok(truth.traits.getHeadsTrait.storagePages.length > 1);
  });

  await test('every call is pinned to the snapshot block', () => {
    assert.deepStrictEqual([...chain.stats.blockTags], ['0x' + chain.block.toString(16)]);
  });

  await test('snapshot holds every Noun ever minted, with burned ones flagged', () => {
    assert.strictEqual(nouns.length, truth.nouns.length);
    assert.deepStrictEqual(nouns, truth.nouns);
    const burned = nouns.filter(n => n.burned);
    assert.ok(burned.length > 10, 'mock has burned Nouns');
    assert.strictEqual(nouns.length - burned.length, 1800);
    assert.deepStrictEqual(nouns.map(n => n.id), nouns.map((_, i) => i), 'IDs are continuous from 0');
  });

  // What the site ships: the two JSON files written by the build script
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tndne-'));
  let traitsData, nounRows;
  await test('build-data writes traits.json and nouns.json', async () => {
    const { report } = await build(outDir);
    traitsData = JSON.parse(fs.readFileSync(path.join(outDir, 'traits.json'), 'utf8'));
    const nounsJson = JSON.parse(fs.readFileSync(path.join(outDir, 'nouns.json'), 'utf8'));
    nounRows = nounsJson.nouns;
    assert.strictEqual(nounsJson.block, chain.block);
    assert.strictEqual(traitsData.source.block, chain.block);
    assert.deepStrictEqual(nounRows, truth.nouns.map(n => [n.id, ...n.seed]));
    assert.deepStrictEqual(nounsJson.burned, truth.nouns.filter(n => n.burned).map(n => n.id));
    assert.deepStrictEqual(traitsData.parts, traits.parts);
    assert.deepStrictEqual(traitsData.palettes, traits.palettes);
    assert.ok(report.some(l => l === 'head: 254 onchain, 254 named, 0 redrawn since @nouns/assets, 0 unnamed'), report.join(' | '));
  });

  await test('a second pull with nothing new leaves the files untouched', async () => {
    const before = fs.statSync(path.join(outDir, 'nouns.json')).mtimeMs;
    const again = await build(outDir);
    assert.strictEqual(again.changed, false);
    assert.strictEqual(fs.statSync(path.join(outDir, 'nouns.json')).mtimeMs, before);
    assert.strictEqual(fs.readFileSync(path.join(outDir, 'nouns.json'), 'utf8').split('\n').length, truth.nouns.length + 3);
  });

  await test('names line up with the art, index for index', () => {
    assert.deepStrictEqual(traitsData.counts, truth.counts);
    assert.strictEqual(traitsData.labels.background.join(), 'Cool,Warm');
    assert.strictEqual(traitsData.slugs.head[0], 'aardvark');
    assert.strictEqual(traitsData.labels.glasses[2], 'Square Black Rgb');
    for (const cat of Lookup.CATEGORIES) {
      assert.strictEqual(new Set(traitsData.slugs[cat]).size, traitsData.slugs[cat].length, cat + ' slugs unique');
    }
  });

  await test('names for newer onchain art: names-extra.json first, then the index', () => {
    const { buildTraits } = require('./build-data.js');
    const extra = JSON.parse(JSON.stringify(snapshot));
    for (let i = 0; i < 5; i++) extra.traits.parts.head.push(extra.traits.parts.head[i]); // 254..258
    extra.traits.parts.body[3] = extra.traits.parts.body[4]; // redrawn onchain, keeps its name
    extra.traits.backgrounds.push('abcdef');
    const { traits: td, report } = buildTraits(extra);
    assert.strictEqual(td.labels.head[254], 'Sock');
    assert.strictEqual(td.slugs.head[257], 'abacus');
    assert.strictEqual(td.labels.head[258], 'Head 258');
    assert.strictEqual(td.slugs.head[258], '258');
    assert.strictEqual(td.labels.body[3], 'Bluegrey');
    assert.ok(report.includes('body: 30 onchain, 30 named, 1 redrawn since @nouns/assets, 0 unnamed'), report.join(' | '));
    assert.strictEqual(td.labels.background[2], '#abcdef');
    assert.deepStrictEqual(td.counts, [3, 30, 143, 259, 23]);
  });

  await test('refuses to name traits when the contract and package are out of step', () => {
    const { buildTraits } = require('./build-data.js');
    const shifted = JSON.parse(JSON.stringify(snapshot));
    shifted.traits.parts.head.shift(); // every head now sits one index early
    assert.throws(() => buildTraits(shifted), /names would be misaligned/);
  });

  await test('renderer matches a literal port of SVGRenderer.sol on every part and 2000 seeds', () => {
    const rand = (() => { let s = 7; return () => (s = (s * 48271) % 2147483647) / 2147483647; })();
    const seeds = [];
    const max = Math.max(...truth.counts);
    for (let i = 0; i < max; i++) seeds.push(truth.counts.map(c => i % c)); // touches every part
    for (let i = 0; i < 2000; i++) seeds.push(truth.counts.map(c => Math.floor(rand() * c)));
    for (const seed of seeds) {
      assert.deepStrictEqual(Renderer.nounPixels(traitsData, seed), referencePixels(seed), seed.join(':'));
    }
  });

  await test('single parts stacked in order give the whole Noun', () => {
    for (const seed of [[0, 3, 7, 11, 2], [1, 29, 142, 253, 22], [0, 0, 0, 0, 0]]) {
      const px = new Array(1024).fill(traitsData.backgrounds[seed[0]]);
      Renderer.PART_ORDER.forEach((cat, i) => {
        Renderer.partPixels(traitsData, cat, seed[i + 1]).forEach((c, k) => { if (c !== null) px[k] = c; });
      });
      assert.deepStrictEqual(px, Renderer.nounPixels(traitsData, seed));
    }
    assert.ok(Renderer.partPixels(traitsData, 'glasses', 0).filter(c => c === null).length > 900);
  });

  await test('SVG output paints the same pixels as the pixel grid', () => {
    const seed = [1, 5, 40, 100, 7];
    const svg = Renderer.renderNoun(traitsData, seed);
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"'));
    const px = new Array(1024).fill(traitsData.backgrounds[seed[0]]);
    const re = /<rect x="(\d+)" y="(\d+)" width="(\d+)" height="1" fill="#([0-9a-f]{6})"\/>/g;
    let m, n = 0;
    while ((m = re.exec(svg))) {
      n++;
      for (let k = 0; k < +m[3]; k++) px[+m[2] * 32 + +m[1] + k] = m[4];
    }
    assert.ok(n > 20);
    assert.deepStrictEqual(px, Renderer.nounPixels(traitsData, seed));
  });

  await test('existence check finds every real Noun and nothing else', () => {
    assert.strictEqual(Lookup.checkExists(nouns[0].seed), null, 'null before data loads');
    Lookup.setComboMap(Lookup.buildComboMap(nounRows));
    for (const n of nouns) {
      const found = Lookup.checkExists(n.seed);
      assert.ok(found !== null && found <= n.id);
    }
    const real = new Set(nouns.map(n => n.seed.join(':')));
    let misses = 0;
    for (let b = 0; b < truth.counts[1]; b++) {
      for (let g = 0; g < truth.counts[4]; g++) {
        const seed = [0, b, 3, 9, g];
        if (!real.has(seed.join(':'))) {
          assert.strictEqual(Lookup.checkExists(seed), null);
          misses++;
        }
      }
    }
    assert.ok(misses > 600);
  });

  await test('Randomize never lands on an existing Noun and stays in range', () => {
    for (let i = 0; i < 5000; i++) {
      const seed = Generator.generateRandomNoun(traitsData.counts, Lookup.checkExists);
      assert.strictEqual(Lookup.checkExists(seed), null);
      seed.forEach((v, c) => assert.ok(Number.isInteger(v) && v >= 0 && v < traitsData.counts[c]));
    }
    // Forced collision: re-rolls away from the one real seed
    const only = [0, 0, 0, 0, 0];
    let calls = 0;
    const seed = Generator.generateRandomNoun([1, 1, 1, 1, 2], s => (calls++, s.join() === only.join() ? 1 : null));
    assert.deepStrictEqual(seed, [0, 0, 0, 0, 1]);
  });

  await test('claim helpers: token ID, ETH amounts and selectors', () => {
    const { parseEther, formatEther } = require('ethers');
    // The token ID is the traits in decimal, three digits each
    assert.strictEqual(Claim.tokenIdOf([1, 20, 95, 88, 14]), 1020095088014n);
    assert.strictEqual(Claim.tokenIdOf([0, 30, 144, 257, 0]), 30144257000n);
    assert.strictEqual(Claim.tokenIdOf([0, 0, 0, 0, 0]), 0n);

    for (const amount of ['0', '0.001', '0.005', '0.01', '1', '12.5', '0.000000000000000001', '.5', '3.']) {
      assert.strictEqual(Claim.parseEth(amount), parseEther(amount.startsWith('.') ? '0' + amount : amount.replace(/\.$/, '')), amount);
    }
    assert.strictEqual(Claim.parseEth('0,02'), parseEther('0.02'), 'comma as decimal point');
    for (const bad of ['', '.', 'abc', '-1', '1e3', '0.0000000000000000001', '1.2.3', ' ']) {
      assert.strictEqual(Claim.parseEth(bad), null, JSON.stringify(bad));
    }
    for (const wei of [0n, 1n, 10n ** 15n, 5n * 10n ** 15n, 10n ** 18n, 16n * 10n ** 15n, 123456789n * 10n ** 12n]) {
      assert.strictEqual(Claim.formatEth(wei), formatEther(wei).replace(/\.0$/, ''), String(wei));
    }

    const sigs = { claim: 'claim(uint256)', priceOf: 'priceOf(address)', isClaimable: 'isClaimable(uint256)' };
    for (const [k, sig] of Object.entries(sigs)) assert.strictEqual(Claim.SEL[k], keccakId(sig).slice(2, 10), k);
    assert.strictEqual(Claim.CONTRACT, require('../contracts/deployments/mainnet.json').address);
    assert.strictEqual(Claim.hasWallet(), false);
  });

  await test('agent files: names, skill copies, links and the face endpoint', () => {
    const zlib = require('zlib');
    const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const traits = JSON.parse(read('public/data/traits.json'));
    const { namesText } = require('./build-data.js');

    // names.json is exactly what the build would write from traits.json
    assert.strictEqual(read('public/data/names.json'), namesText(traits), 'names.json is out of date: run node scripts/build-data.js');
    const names = JSON.parse(read('public/data/names.json'));
    assert.deepStrictEqual(Object.values(names.counts), traits.counts);
    assert.strictEqual(names.contract, Claim.CONTRACT);

    // the skill on the site and the copy for skill registries are the same text, with valid front matter
    const skill = read('public/skill.md');
    assert.strictEqual(read('skills/this-noun-does-not-exist/SKILL.md'), skill);
    assert.strictEqual(read('skills/this-noun-does-not-exist/scripts/claim.mjs'), read('public/agents/claim.mjs'));
    const front = /^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---\n/.exec(skill);
    assert.ok(front && front[1] === 'this-noun-does-not-exist' && front[2].length <= 1024, 'skill front matter');
    assert.ok(skill.split('\n').length < 500);
    assert.ok(skill.includes(Claim.CONTRACT));
    // every selector the skill quotes is the real one, and its worked example is right
    for (const [sig, kind] of [['claim(uint256)', 'fn'], ['AlreadyClaimed()', 'err'], ['NounExists(uint256)', 'err'], ['Underpaid(uint256)', 'err'], ['InvalidTraits()', 'err'], ['InvalidTokenId()', 'err'], ['RegistryBehind()', 'err']]) {
      assert.ok(skill.includes(keccakId(sig).slice(0, 10)), `${kind} ${sig} selector is in the skill`);
    }
    assert.ok(skill.includes('0x379607f5' + (1013142171019n).toString(16).padStart(64, '0')), 'calldata example');
    assert.strictEqual(Claim.tokenIdOf([1, 13, 142, 171, 19]), 1013142171019n);
    // the traits used in the skill's example are that token
    assert.deepStrictEqual(['warm', 'grayscale-9', 'gnars', 'rangefinder', 'square-yellow-orange-multi'], [1, 13, 142, 171, 19].map((v, i) => names.traits[Lookup.CATEGORIES[i]][v]));

    // every same-site file the skill and llms.txt point to exists
    const routes = f => f === '/' || f.startsWith('/face/') || f.startsWith('/api/face') || fs.existsSync(path.join(__dirname, '../public', f.replace(/\/$/, '/index.html')));
    for (const doc of [skill, read('public/llms.txt')]) {
      for (const m of doc.matchAll(/https:\/\/thisnoundoesnotexist\.com(\/[^\s)`"']*)?/g)) assert.ok(routes((m[1] || '/').split('?')[0].replace(/[.,]$/, '')), 'missing file for ' + m[0]);
    }

    // ABI file parses and holds what an agent needs
    const abi = JSON.parse(read('public/agents/abi.json'));
    for (const fn of ['claim', 'isClaimable', 'priceOf', 'ownerOf', 'tokenURI', 'sync', 'synced']) assert.ok(abi.some(x => x.type === 'function' && x.name === fn), fn);

    // face endpoint: SVG is the site renderer's, PNG decodes to the same pixels, bad IDs are refused
    const face = require('../api/face.js');
    const call = url => { const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = body; } }; face({ url }, res); return res; };
    const seed = [1, 13, 142, 171, 19];
    let r = call('/api/face?id=1013142171019');
    assert.strictEqual(r.statusCode, 200); assert.strictEqual(r.headers['Content-Type'], 'image/svg+xml');
    assert.ok(r.body.replace(' width="320" height="320"', '') === Renderer.renderNoun(traits, seed), 'SVG differs from the site renderer');
    r = call('/api/face?id=1013142171019&format=png&size=96');
    assert.strictEqual(r.headers['Content-Type'], 'image/png');
    assert.strictEqual(r.body.readUInt32BE(16), 96); assert.strictEqual(r.body.readUInt32BE(20), 96);
    const idat = r.body.subarray(41, 41 + r.body.readUInt32BE(33));
    const raw = zlib.inflateSync(idat), px = Renderer.nounPixels(traits, seed);
    for (const [x, y] of [[0, 0], [16, 12], [15, 25], [31, 31], [10, 13]]) {
      const o = (y * 3 + 1) * (1 + 96 * 3) + 1 + (x * 3 + 1) * 3;
      assert.strictEqual(raw.subarray(o, o + 3).toString('hex'), String(px[y * 32 + x]).replace('#', '').toLowerCase(), `pixel ${x},${y}`);
    }
    assert.strictEqual(call('/api/face?id=1013142171019&format=png').body.readUInt32BE(16), 512);
    assert.strictEqual(call('/api/face?id=1013142171019&format=png&size=99999').body.readUInt32BE(16), 2048);
    for (const bad of ['', 'abc', '-5', '2000000000000', '1031000000000', '1013142258019', '9999999999999999']) assert.strictEqual(call('/api/face?id=' + bad).statusCode, 400, bad);
  });

  await test('stats endpoint: claimed count, RPC fallback, failure', async () => {
    const stats = require('../api/stats.js');
    const realFetch = global.fetch;
    const call = async () => { const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = body; } }; await stats({ url: '/api/stats' }, res); return res; };
    const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
    try {
      let calls = [];
      global.fetch = async (url, opts) => { calls.push([url, JSON.parse(opts.body)]); return { json: async () => ({ result: word(12746) }) }; };
      let r = await call();
      assert.strictEqual(r.statusCode, 200);
      assert.deepStrictEqual(JSON.parse(r.body), { claimed: 12746, contract: Claim.CONTRACT, chainId: 1 });
      assert.ok(r.headers['Cache-Control'].includes('s-maxage=60'));
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0][1].params[0].to, Claim.CONTRACT);
      assert.strictEqual(calls[0][1].params[0].data, keccakId('totalSupply()').slice(0, 10));
      // first RPC down or answering nonsense: the next one is used
      calls = [];
      global.fetch = async url => { calls.push(url); if (calls.length === 1) throw new Error('down'); if (calls.length === 2) return { json: async () => ({ error: { message: 'no' } }) }; return { json: async () => ({ result: word(7) }) }; };
      r = await call();
      assert.strictEqual(JSON.parse(r.body).claimed, 7); assert.strictEqual(calls.length, 3);
      // nothing answers: an error that is never cached
      global.fetch = async () => { throw new Error('down'); };
      r = await call();
      assert.strictEqual(r.statusCode, 502); assert.strictEqual(r.headers['Cache-Control'], 'no-store');
    } finally { global.fetch = realFetch; }
  });

  await test('falls over to the next RPC when one is down', async () => {
    const fresh = createMockChain({ nounCount: 50 });
    const seen = installFetch(fresh, { deadUrls: [Chain.RPC_URLS[0], Chain.RPC_URLS[1]] });
    const out = await Chain.loadSnapshot();
    assert.strictEqual(out.nouns.filter(n => !n.burned).length, 50);
    assert.ok(seen.includes(Chain.RPC_URLS[2]));
    assert.ok(!seen.includes(Chain.RPC_URLS[3]));
    assert.strictEqual(seen.filter(u => u === Chain.RPC_URLS[0]).length, 2, 'a dead endpoint gets one retry');
  });

  await test('fails loudly when no RPC answers', async () => {
    installFetch(chain, { deadUrls: Chain.RPC_URLS });
    await assert.rejects(Chain.loadSnapshot(), /Could not reach Ethereum/);
  });

  console.log(`\n${passed} passed, mock chain served ${chain.stats.requests} requests ${JSON.stringify(chain.stats.methods)}`);
})();
