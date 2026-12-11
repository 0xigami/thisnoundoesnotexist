// A stand-in Ethereum node for tests.
// Answers the same JSON-RPC calls the site makes, with responses ABI-encoded
// by ethers from the real contract signatures and art packed the way the
// Nouns deploy scripts pack it: abi.encode(bytes[]) -> raw DEFLATE -> SSTORE2.
const zlib = require('zlib');
const { Interface, AbiCoder, getAddress } = require('ethers');
const { ImageData } = require('@nouns/assets');

const TOKEN = '0x9C8fF314C9Bc7F6e59A9d9225Fb22946427eDC03';
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const DESCRIPTOR = '0x33A9c445fb4FB21f2c030A6b2d3e2F12D017BFAC';
const ART = '0x6544bC8A0dE6ECe429F14840BA74611cA5098A92';

const PAGE = 'tuple(uint16 imageCount, uint80 decompressedLength, address pointer)';
const TRAIT = `tuple(${PAGE}[] storagePages, uint256 storedImagesCount)`;

const tokenAbi = new Interface([
  'function descriptor() view returns (address)',
  'function totalSupply() view returns (uint256)',
  'function tokenByIndex(uint256) view returns (uint256)',
  'function seeds(uint256) view returns (uint48 background, uint48 body, uint48 accessory, uint48 head, uint48 glasses)',
]);
const descriptorAbi = new Interface(['function art() view returns (address)']);
const artAbi = new Interface([
  'function palettes(uint8) view returns (bytes)',
  'function backgrounds(uint256) view returns (string)',
  `function getBodiesTrait() view returns (${TRAIT})`,
  `function getAccessoriesTrait() view returns (${TRAIT})`,
  `function getHeadsTrait() view returns (${TRAIT})`,
  `function getGlassesTrait() view returns (${TRAIT})`,
]);
const multicallAbi = new Interface([
  'function aggregate3(tuple(address target, bool allowFailure, bytes callData)[] calls) payable returns (tuple(bool success, bytes returnData)[] returnData)',
]);

// Small deterministic PRNG so every run sees the same chain
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createMockChain({ nounCount = 1800, pageSplits = [0.9, 0.06, 0.04] } = {}) {
  const rand = prng(42);
  const coder = AbiCoder.defaultAbiCoder();
  const code = {}; // pointer address (lowercase) -> runtime code hex
  let pointerSeq = 1;

  function storePage(images) {
    const encoded = Buffer.from(coder.encode(['bytes[]'], [images]).slice(2), 'hex');
    const compressed = zlib.deflateRawSync(encoded);
    const pointer = getAddress('0x' + (pointerSeq++).toString(16).padStart(40, 'a'));
    code[pointer.toLowerCase()] = '0x00' + compressed.toString('hex');
    return { imageCount: images.length, decompressedLength: encoded.length, pointer };
  }

  // Split each trait over several pages, like art added in later proposals
  function buildTrait(list) {
    const images = list.map(i => i.data);
    const pages = [];
    let start = 0;
    pageSplits.forEach((share, k) => {
      const end = k === pageSplits.length - 1 ? images.length : Math.min(images.length, start + Math.max(1, Math.round(images.length * share)));
      if (end > start) pages.push(storePage(images.slice(start, end)));
      start = end;
    });
    return { storagePages: pages, storedImagesCount: images.length };
  }

  const traits = {
    getBodiesTrait: buildTrait(ImageData.images.bodies),
    getAccessoriesTrait: buildTrait(ImageData.images.accessories),
    getHeadsTrait: buildTrait(ImageData.images.heads),
    getGlassesTrait: buildTrait(ImageData.images.glasses),
  };
  // populate-descriptor: setPalette(0, `0x000000${palette.join('')}`)
  const palette = '0x000000' + ImageData.palette.join('');
  const backgrounds = ImageData.bgcolors;
  const counts = [
    backgrounds.length,
    ImageData.images.bodies.length,
    ImageData.images.accessories.length,
    ImageData.images.heads.length,
    ImageData.images.glasses.length,
  ];

  // Nouns: some IDs burned, enumeration order scrambled like swap-and-pop leaves it
  const nouns = []; // every Noun ever minted
  const seeds = {};
  let alive = 0;
  for (let id = 0; alive < nounCount; id++) {
    const seed = counts.map(c => Math.floor(rand() * c));
    seeds[id] = seed; // seeds stay in storage even for burned Nouns
    const burned = rand() < 0.03;
    if (!burned) alive++;
    nouns.push({ id, seed, burned });
  }
  const enumeration = nouns.filter(n => !n.burned).map(n => n.id);
  for (let i = enumeration.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [enumeration[i], enumeration[j]] = [enumeration[j], enumeration[i]];
  }

  class Revert extends Error {}

  function call(to, data) {
    const target = to.toLowerCase();
    if (target === TOKEN.toLowerCase()) {
      const tx = tokenAbi.parseTransaction({ data });
      if (!tx) throw new Revert();
      if (tx.name === 'descriptor') return tokenAbi.encodeFunctionResult('descriptor', [DESCRIPTOR]);
      if (tx.name === 'totalSupply') return tokenAbi.encodeFunctionResult('totalSupply', [enumeration.length]);
      if (tx.name === 'tokenByIndex') {
        const i = Number(tx.args[0]);
        if (i >= enumeration.length) throw new Revert();
        return tokenAbi.encodeFunctionResult('tokenByIndex', [enumeration[i]]);
      }
      if (tx.name === 'seeds') {
        return tokenAbi.encodeFunctionResult('seeds', seeds[Number(tx.args[0])] || [0, 0, 0, 0, 0]);
      }
    }
    if (target === DESCRIPTOR.toLowerCase()) {
      const tx = descriptorAbi.parseTransaction({ data });
      if (tx && tx.name === 'art') return descriptorAbi.encodeFunctionResult('art', [ART]);
    }
    if (target === ART.toLowerCase()) {
      const tx = artAbi.parseTransaction({ data });
      if (!tx) throw new Revert();
      if (tx.name === 'palettes') {
        if (Number(tx.args[0]) !== 0) throw new Revert();
        return artAbi.encodeFunctionResult('palettes', [palette]);
      }
      if (tx.name === 'backgrounds') {
        const i = Number(tx.args[0]);
        if (i >= backgrounds.length) throw new Revert();
        return artAbi.encodeFunctionResult('backgrounds', [backgrounds[i]]);
      }
      if (traits[tx.name]) return artAbi.encodeFunctionResult(tx.name, [traits[tx.name]]);
    }
    if (target === MULTICALL3.toLowerCase()) {
      const tx = multicallAbi.parseTransaction({ data });
      if (!tx) throw new Revert();
      const results = tx.args[0].map(c => {
        try {
          return { success: true, returnData: call(c.target, c.callData) };
        } catch (e) {
          if (!(e instanceof Revert)) throw e;
          if (!c.allowFailure) throw e;
          return { success: false, returnData: '0x' };
        }
      });
      return multicallAbi.encodeFunctionResult('aggregate3', [results]);
    }
    throw new Revert();
  }

  const BLOCK = '0x1800000';
  const stats = { requests: 0, methods: {}, blockTags: new Set() };

  // Takes a parsed JSON-RPC request, returns the response object
  function handle(req) {
    stats.requests++;
    stats.methods[req.method] = (stats.methods[req.method] || 0) + 1;
    try {
      if (req.method === 'eth_blockNumber') return { jsonrpc: '2.0', id: req.id, result: BLOCK };
      stats.blockTags.add(req.params[1]);
      if (req.method === 'eth_call') {
        return { jsonrpc: '2.0', id: req.id, result: call(req.params[0].to, req.params[0].data) };
      }
      if (req.method === 'eth_getCode') {
        return { jsonrpc: '2.0', id: req.id, result: code[req.params[0].toLowerCase()] || '0x' };
      }
      return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'method not found' } };
    } catch (e) {
      if (e instanceof Revert) return { jsonrpc: '2.0', id: req.id, error: { code: 3, message: 'execution reverted' } };
      throw e;
    }
  }

  return { handle, stats, block: parseInt(BLOCK, 16), truth: { nouns, counts, backgrounds, palette: ['000000', ...ImageData.palette.slice(1)], images: ImageData.images, traits } };
}

module.exports = { createMockChain, TOKEN, MULTICALL3, DESCRIPTOR, ART };
