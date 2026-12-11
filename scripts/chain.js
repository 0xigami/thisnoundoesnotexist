// Contract reader for Nouns (build time only, never shipped to the browser)
// Pulls trait art, palette, backgrounds and every Noun seed straight from
// the Nouns contracts over JSON-RPC. No indexer.
//
//   NounsToken.descriptor()  -> NounsDescriptor
//   NounsDescriptor.art()    -> NounsArt
//   NounsArt.get*Trait()     -> storage pages (SSTORE2 pointers)
//   eth_getCode(pointer)     -> 0x00 + raw DEFLATE of abi.encode(bytes[])
//   NounsToken.seeds(id)     -> background, body, accessory, head, glasses

(function () {
  const NOUNS_TOKEN = '0x9c8ff314c9bc7f6e59a9d9225fb22946427edc03';
  const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';

  // Mainnet endpoints, tried in order. First one that answers is kept.
  // Set RPC_URL to put your own endpoint first.
  const RPC_URLS = [
    'https://ethereum-rpc.publicnode.com',
    'https://eth.llamarpc.com',
    'https://eth.drpc.org',
    'https://1rpc.io/eth',
  ];
  if (typeof process !== 'undefined' && process.env && process.env.RPC_URL) RPC_URLS.unshift(process.env.RPC_URL);

  // Function selectors (first 4 bytes of keccak256 of the signature)
  const SEL = {
    descriptor: '303e74df',          // descriptor()
    totalSupply: '18160ddd',         // totalSupply()
    tokenByIndex: '4f6ccce7',        // tokenByIndex(uint256)
    seeds: 'f0503e80',               // seeds(uint256)
    art: '301bd28e',                 // art()
    palettes: 'bc2d45fe',            // palettes(uint8)
    backgrounds: '04bde4dd',         // backgrounds(uint256)
    getBodiesTrait: '222a36d0',      // getBodiesTrait()
    getAccessoriesTrait: 'c64b2f5d', // getAccessoriesTrait()
    getHeadsTrait: '368013dc',       // getHeadsTrait()
    getGlassesTrait: 'e73dd383',     // getGlassesTrait()
    aggregate3: '82ad56cb',          // aggregate3((address,bool,bytes)[])
  };

  const BATCH = 400;          // sub-calls per multicall
  const MAX_BACKGROUNDS = 16; // probed with allowFailure, stops at first revert
  const TIMEOUT_MS = 20000;
  const RETRY_MS = 1000;

  // ---- JSON-RPC ----

  let rpcIndex = 0;
  let blockTag = 'latest'; // pinned to one block by loadSnapshot

  async function rpcOnce(url, method, params) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || 'RPC error');
      // Every call made here returns data, so an empty result means a bad node
      if (typeof json.result !== 'string' || json.result.length <= 2) throw new Error('empty result');
      return json.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async function rpc(method, params) {
    let lastErr;
    for (let i = 0; i < RPC_URLS.length; i++) {
      const idx = (rpcIndex + i) % RPC_URLS.length;
      // Public endpoints rate limit now and then: give each one a second try
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const result = await rpcOnce(RPC_URLS[idx], method, params);
          rpcIndex = idx;
          return result;
        } catch (e) {
          lastErr = e;
          if (attempt === 0) await new Promise(r => setTimeout(r, RETRY_MS));
        }
      }
    }
    throw new Error('Could not reach Ethereum: ' + (lastErr && lastErr.message));
  }

  function ethCall(to, data) {
    return rpc('eth_call', [{ to, data: '0x' + data }, blockTag]);
  }

  // ---- ABI helpers (hex strings without 0x, positions in bytes) ----

  const strip = h => (h.startsWith('0x') ? h.slice(2) : h);
  const word = (h, pos) => h.substr(pos * 2, 64);
  const num = (h, pos) => parseInt(word(h, pos), 16);
  const pad = v => v.toString(16).padStart(64, '0');
  const addr = (h, pos) => '0x' + word(h, pos).slice(24);

  // Dynamic `bytes` whose length word sits at pos
  function bytesAt(h, pos) {
    return h.substr((pos + 32) * 2, num(h, pos) * 2);
  }

  // Return data that is a single dynamic `bytes` or `string`
  function singleBytes(h) {
    return bytesAt(h, num(h, 0));
  }

  // Dynamic array of dynamic items (bytes[] or tuple[]) starting at pos.
  // Returns the byte position of each item.
  function dynArrayItems(h, pos) {
    const n = num(h, pos);
    const base = pos + 32;
    const out = [];
    for (let i = 0; i < n; i++) out.push(base + num(h, base + i * 32));
    return out;
  }

  function encodeAggregate3(calls) {
    let heads = '';
    let tails = '';
    let offset = calls.length * 32;
    for (const c of calls) {
      const len = c.data.length / 2;
      const elem =
        strip(c.target).padStart(64, '0') + // target
        pad(1) +                            // allowFailure
        pad(96) +                           // offset to callData
        pad(len) +
        c.data.padEnd(Math.ceil(len / 32) * 64, '0');
      heads += pad(offset);
      tails += elem;
      offset += elem.length / 2;
    }
    return SEL.aggregate3 + pad(32) + pad(calls.length) + heads + tails;
  }

  function decodeAggregate3(ret) {
    const h = strip(ret);
    return dynArrayItems(h, num(h, 0)).map(pos => ({
      success: num(h, pos) === 1,
      data: bytesAt(h, pos + num(h, pos + 32)),
    }));
  }

  async function multicall(calls) {
    const out = [];
    const jobs = [];
    for (let i = 0; i < calls.length; i += BATCH) {
      const chunk = calls.slice(i, i + BATCH);
      jobs.push(ethCall(MULTICALL3, encodeAggregate3(chunk)).then(decodeAggregate3));
    }
    for (const part of await Promise.all(jobs)) out.push(...part);
    if (out.length !== calls.length) throw new Error('multicall length mismatch');
    return out;
  }

  // ---- Trait pages ----

  // struct Trait { NounArtStoragePage[] storagePages; uint256 storedImagesCount; }
  // struct NounArtStoragePage { uint16 imageCount; uint80 decompressedLength; address pointer; }
  function decodeTrait(h) {
    const t = num(h, 0);
    const arr = t + num(h, t);
    const n = num(h, arr);
    const pages = [];
    for (let i = 0; i < n; i++) {
      const p = arr + 32 + i * 96;
      pages.push({
        imageCount: num(h, p),
        decompressedLength: num(h, p + 32),
        pointer: addr(h, p + 64),
      });
    }
    return { pages, storedImagesCount: num(h, t + 32) };
  }

  function hexToBytes(h) {
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
    return out;
  }

  function bytesToHex(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
    return s;
  }

  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // One storage page -> array of image hex strings
  async function readPage(page) {
    const code = strip(await rpc('eth_getCode', [page.pointer, blockTag]));
    // SSTORE2 prefixes the stored data with a STOP byte
    const inflated = await inflateRaw(hexToBytes(code.slice(2)));
    if (inflated.length !== page.decompressedLength) throw new Error('page length mismatch');
    const h = bytesToHex(inflated);
    const images = dynArrayItems(h, num(h, 0)).map(pos => bytesAt(h, pos));
    if (images.length !== page.imageCount) throw new Error('page image count mismatch');
    return images;
  }

  async function readTrait(trait) {
    const pages = await Promise.all(trait.pages.map(readPage));
    const images = [].concat(...pages);
    if (images.length !== trait.storedImagesCount) throw new Error('trait image count mismatch');
    return images;
  }

  function decodePalette(h) {
    const colors = [];
    for (let i = 0; i + 6 <= h.length; i += 6) colors.push(h.substr(i, 6));
    return colors;
  }

  // ---- Public API ----

  // Everything needed to draw any Noun
  async function loadTraits() {
    const descriptor = addr(strip(await ethCall(NOUNS_TOKEN, SEL.descriptor)), 0);
    const art = addr(strip(await ethCall(descriptor, SEL.art)), 0);

    const calls = [
      { target: art, data: SEL.palettes + pad(0) },
      { target: art, data: SEL.getBodiesTrait },
      { target: art, data: SEL.getAccessoriesTrait },
      { target: art, data: SEL.getHeadsTrait },
      { target: art, data: SEL.getGlassesTrait },
    ];
    for (let i = 0; i < MAX_BACKGROUNDS; i++) {
      calls.push({ target: art, data: SEL.backgrounds + pad(i) });
    }
    const res = await multicall(calls);
    for (let i = 0; i < 5; i++) {
      if (!res[i].success) throw new Error('art call failed');
    }

    const backgrounds = [];
    for (let i = 5; i < res.length && res[i].success; i++) {
      backgrounds.push(new TextDecoder().decode(hexToBytes(singleBytes(res[i].data))));
    }

    const [bodies, accessories, heads, glasses] = await Promise.all(
      [1, 2, 3, 4].map(i => readTrait(decodeTrait(res[i].data)))
    );

    const palettes = { 0: decodePalette(singleBytes(res[0].data)) };

    // Images name their palette in byte 0. Only palette 0 is in use today,
    // but fetch any other one an image asks for.
    const wanted = new Set();
    for (const list of [bodies, accessories, heads, glasses]) {
      for (const img of list) wanted.add(parseInt(img.substr(0, 2), 16));
    }
    wanted.delete(0);
    if (wanted.size) {
      const idxs = [...wanted];
      const extra = await multicall(idxs.map(i => ({ target: art, data: SEL.palettes + pad(i) })));
      idxs.forEach((idx, k) => {
        if (extra[k].success) palettes[idx] = decodePalette(singleBytes(extra[k].data));
      });
    }

    return {
      descriptor,
      art,
      palettes,
      backgrounds,
      parts: { body: bodies, accessory: accessories, head: heads, glasses },
    };
  }

  // Every Noun ever minted, burned ones included.
  // tokenByIndex lists the Nouns that still exist. IDs are handed out in order,
  // so every ID up to the highest one was minted, and any ID missing from the
  // list was burned. Seeds stay in storage after a burn.
  async function loadNouns() {
    const total = num(strip(await ethCall(NOUNS_TOKEN, SEL.totalSupply)), 0);

    const idCalls = [];
    for (let i = 0; i < total; i++) idCalls.push({ target: NOUNS_TOKEN, data: SEL.tokenByIndex + pad(i) });
    const existing = new Set((await multicall(idCalls)).filter(r => r.success).map(r => num(r.data, 0)));
    if (!existing.size) return [];

    const ids = [];
    for (let id = 0; id <= Math.max(...existing); id++) ids.push(id);

    const seedRes = await multicall(ids.map(id => ({ target: NOUNS_TOKEN, data: SEL.seeds + pad(id) })));
    const nouns = [];
    ids.forEach((id, k) => {
      const r = seedRes[k];
      if (!r.success) throw new Error('seeds(' + id + ') failed');
      nouns.push({ id, seed: [0, 1, 2, 3, 4].map(w => num(r.data, w * 32)), burned: !existing.has(id) });
    });
    return nouns;
  }

  // Traits and Nouns read at one block, so the snapshot is consistent
  async function loadSnapshot() {
    blockTag = await rpc('eth_blockNumber', []);
    try {
      const [traits, nouns] = await Promise.all([loadTraits(), loadNouns()]);
      return { block: parseInt(blockTag, 16), traits, nouns };
    } finally {
      blockTag = 'latest';
    }
  }

  module.exports = { loadSnapshot, loadTraits, loadNouns, NOUNS_TOKEN, MULTICALL3, RPC_URLS, SEL };
})();
