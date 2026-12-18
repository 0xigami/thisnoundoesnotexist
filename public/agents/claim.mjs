#!/usr/bin/env node
// Claim a Noun that does not exist (TNDNE) from your own wallet. https://thisnoundoesnotexist.com/skill.md
//
//   node claim.mjs --traits warm,grayscale-9,gnars,rangefinder,square-yellow-orange-multi
//   node claim.mjs --id 1013142171019
//   node claim.mjs --random
//
// Without --send it only reads and prints what it would do. To claim:
//
//   PRIVATE_KEY=0x... node claim.mjs --id 1013142171019 --send
//
// Options: --rpc <url> (or RPC_URL), --address <wallet> (to check a price without a key),
//          --pay (allow a claim that costs ETH: only a wallet's first claim is free)
// Needs Node 18+ and `npm install ethers`. The key is used to sign here and is sent nowhere.
import { readFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { Contract, JsonRpcProvider, Wallet, formatEther } from 'ethers';

const CONTRACT = '0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50';
const ORDER = ['background', 'body', 'accessory', 'head', 'glasses'];
const ABI = [
  'function claim(uint256 tokenId) payable',
  'function isClaimable(uint256 tokenId) view returns (bool)',
  'function priceOf(address wallet) view returns (uint256)',
  'function synced() view returns (bool)',
  'function sync(uint256 max) returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
];

const args = process.argv.slice(2);
const flag = name => args.includes('--' + name);
const option = name => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined; };
const fail = message => { console.log(JSON.stringify({ ok: false, error: message }, null, 1)); process.exit(1); };

async function loadNames() {
  const source = option('names') || 'https://thisnoundoesnotexist.com/data/names.json';
  if (!/^https?:/.test(source)) return JSON.parse(readFileSync(source, 'utf8'));
  const response = await fetch(source);
  if (!response.ok) fail(`could not load trait names from ${source}`);
  return response.json();
}

const tokenIdOf = seed => seed.reduce((id, v) => id * 1000n + BigInt(v), 0n);

const names = await loadNames();
const counts = ORDER.map(k => names.counts[k]);

let seed;
if (option('id')) {
  if (!/^\d{1,15}$/.test(option('id'))) fail('--id must be a number');
  let n = BigInt(option('id'));
  seed = [];
  for (let i = 0; i < 5; i++) { seed.unshift(Number(n % 1000n)); n /= 1000n; }
  if (n !== 0n) fail('--id is too large to be a token ID');
} else if (option('traits')) {
  const parts = option('traits').split(',').map(s => s.trim().toLowerCase());
  if (parts.length !== 5) fail('--traits needs five values in this order: ' + ORDER.join(','));
  seed = parts.map((value, i) => {
    if (/^\d+$/.test(value)) return Number(value);
    const index = names.traits[ORDER[i]].indexOf(value.replace(/\s+/g, '-'));
    if (index < 0) fail(`unknown ${ORDER[i]} "${value}". Names are in https://thisnoundoesnotexist.com/data/names.json`);
    return index;
  });
} else if (!flag('random')) {
  fail('say which Noun: --traits a,b,c,d,e or --id <tokenId> or --random');
}
if (seed) seed.forEach((v, i) => { if (v >= counts[i]) fail(`${ORDER[i]} ${v} is out of range, there are ${counts[i]}`); });

const provider = new JsonRpcProvider(option('rpc') || process.env.RPC_URL || 'https://ethereum-rpc.publicnode.com');
const key = process.env.PRIVATE_KEY;
const wallet = key ? new Wallet(key, provider) : null;
const address = wallet ? wallet.address : option('address');
const tndne = new Contract(CONTRACT, ABI, wallet || provider);

if ((await provider.getNetwork()).chainId !== 1n) fail('the RPC is not Ethereum mainnet (chain ID 1)');

let claimable;
if (seed) claimable = await tndne.isClaimable(tokenIdOf(seed));
else {
  // --random: keep rolling until one is free. Nearly all of them are.
  for (let tries = 0; tries < 50 && !claimable; tries++) {
    seed = counts.map(c => randomInt(c));
    claimable = await tndne.isClaimable(tokenIdOf(seed));
  }
}
const tokenId = tokenIdOf(seed);
const price = address ? await tndne.priceOf(address) : null;
const plan = {
  tokenId: tokenId.toString(),
  traits: Object.fromEntries(ORDER.map((k, i) => [k, names.traits[k][seed[i]]])),
  claimable,
  wallet: address || null,
  priceEth: price === null ? null : formatEther(price),
  preview: `https://thisnoundoesnotexist.com/face/${tokenId}.png`,
};

if (!claimable) fail(`token ${tokenId} cannot be claimed: someone has it, or a real Noun has those traits. Change one trait.`);
if (!flag('send')) {
  console.log(JSON.stringify({ ok: true, sent: false, ...plan, next: 'add --send with PRIVATE_KEY set to claim it' }, null, 1));
  process.exit(0);
}
if (!wallet) fail('--send needs PRIVATE_KEY set to the key of the wallet that will own the Noun');
if (price > 0n && !flag('pay')) fail(`this wallet has claimed before, so this claim costs ${formatEther(price)} ETH. Add --pay if that is intended.`);

if (!(await tndne.synced())) await (await tndne.sync(10)).wait();   // a new real Noun was minted and nobody has registered it yet
const tx = await tndne.claim(tokenId, { value: price });
const receipt = await tx.wait();
const owner = await tndne.ownerOf(tokenId);
console.log(JSON.stringify({
  ok: receipt.status === 1 && owner.toLowerCase() === wallet.address.toLowerCase(),
  sent: true,
  ...plan,
  owner,
  transaction: tx.hash,
  gasUsed: receipt.gasUsed.toString(),
  image: `https://thisnoundoesnotexist.com/face/${tokenId}.png`,
  token: `https://etherscan.io/nft/${CONTRACT}/${tokenId}`,
}, null, 1));
