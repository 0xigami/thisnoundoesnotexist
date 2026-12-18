// How many TNDNEs have been claimed so far, read from the contract.
//
//   /api/stats  ->  { "claimed": 12746, "contract": "0x092D...", "chainId": 1 }
//
// The site shows this number over the Noun. Cached at the edge for a minute, and a stale
// answer is served while a fresh one is fetched, so visitors never wait on an RPC.
const CONTRACT = '0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50';
const TOTAL_SUPPLY = '0x18160ddd';
const RPCS = [
  process.env.RPC_URL,
  'https://ethereum-rpc.publicnode.com',
  'https://eth.llamarpc.com',
  'https://eth.drpc.org',
  'https://1rpc.io/eth',
].filter(Boolean);

async function totalSupply(rpc) {
  const res = await fetch(rpc, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: CONTRACT, data: TOTAL_SUPPLY }, 'latest'] }),
    signal: AbortSignal.timeout(4000),
  });
  const json = await res.json();
  if (typeof json.result !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(json.result)) throw new Error('bad answer');
  return Number(BigInt(json.result));
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  for (const rpc of RPCS) {
    try {
      const claimed = await totalSupply(rpc);
      res.statusCode = 200;
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=3600');
      return res.end(JSON.stringify({ claimed, contract: CONTRACT, chainId: 1 }));
    } catch (e) { /* try the next one */ }
  }
  res.statusCode = 502;
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error: 'could not reach Ethereum' }));
};
