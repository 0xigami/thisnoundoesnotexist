// Claiming: talks to the TNDNE contract through the visitor's own wallet.
// No RPC endpoint of our own: every read and the claim itself go through the wallet.

(function () {
  const CONTRACT = '0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50';
  const CHAIN_ID = 1n; // Ethereum mainnet

  // Function selectors (first 4 bytes of keccak256 of the signature)
  const SEL = {
    claim: '379607f5',       // claim(uint256)
    priceOf: 'b95ed06f',     // priceOf(address)
    isClaimable: '89610a09', // isClaimable(uint256)
  };

  const WEI = 10n ** 18n;
  const pad = v => BigInt(v).toString(16).padStart(64, '0');

  // The token ID is the Noun: background, body, accessory, head, glasses, three digits each
  function tokenIdOf(seed) {
    return seed.reduce((id, v) => id * 1000n + BigInt(v), 0n);
  }

  // "0.005" -> 5000000000000000n. null if it is not a plain decimal amount.
  function parseEth(text) {
    const m = /^(\d*)(?:\.(\d{0,18}))?$/.exec(String(text).trim().replace(',', '.'));
    if (!m || (m[1] === '' && !m[2])) return null;
    return BigInt(m[1] || '0') * WEI + BigInt((m[2] || '').padEnd(18, '0'));
  }

  // 5000000000000000n -> "0.005"
  function formatEth(wei) {
    const s = wei.toString().padStart(19, '0');
    const frac = s.slice(-18).replace(/0+$/, '');
    return s.slice(0, -18) + (frac ? '.' + frac : '');
  }

  // ---- Wallet discovery (EIP-6963, with window.ethereum as the fallback) ----

  // Every wallet in this browser announces itself: MetaMask, Phantom, Ambire and so on
  const announced = []; // { id, name, icon, provider }
  let chosen = null;    // the wallet the visitor picked

  if (typeof window !== 'undefined') {
    window.addEventListener('eip6963:announceProvider', e => {
      const { info, provider } = e.detail || {};
      if (!info || !provider || announced.some(w => w.id === info.uuid || w.provider === provider)) return;
      // Icons are only ever shown from inline image data, never fetched from a wallet-supplied address
      const icon = typeof info.icon === 'string' && /^data:image\//.test(info.icon) ? info.icon : null;
      announced.push({ id: info.uuid, name: String(info.name || 'Wallet'), icon, provider });
    });
    window.dispatchEvent(new Event('eip6963:requestProvider'));
  }

  // The wallets to choose from. Older wallets that do not announce show up as one "Browser wallet"
  function wallets() {
    if (announced.length) return announced.slice();
    if (typeof window !== 'undefined' && window.ethereum) {
      return [{ id: 'injected', name: 'Browser wallet', icon: null, provider: window.ethereum }];
    }
    return [];
  }

  function choose(id) {
    chosen = wallets().find(w => w.id === id) || null;
    return chosen;
  }

  function chosenWallet() {
    return chosen;
  }

  function getProvider() {
    return chosen ? chosen.provider : null;
  }

  function hasWallet() {
    return wallets().length > 0;
  }

  function request(method, params) {
    return getProvider().request(params === undefined ? { method } : { method, params });
  }

  // Returns the connected account, asking the wallet if needed
  async function connect() {
    const accounts = await request('eth_requestAccounts');
    if (!accounts || !accounts.length) throw new Error('No account');
    return accounts[0];
  }

  async function onMainnet() {
    return BigInt(await request('eth_chainId')) === CHAIN_ID;
  }

  function switchToMainnet() {
    return request('wallet_switchEthereumChain', [{ chainId: '0x1' }]);
  }

  function read(data) {
    return request('eth_call', [{ to: CONTRACT, data: '0x' + data }, 'latest']);
  }

  // What this wallet pays for its next claim, in wei. Zero for its first.
  async function priceOf(account) {
    return BigInt(await read(SEL.priceOf + pad(account)));
  }

  // True if nobody has claimed this Noun and no real Noun has its traits
  async function isClaimable(tokenId) {
    return BigInt(await read(SEL.isClaimable + pad(tokenId))) === 1n;
  }

  // Sends the claim. Resolves to the transaction hash once the wallet has signed.
  function claim(account, tokenId, valueWei) {
    return request('eth_sendTransaction', [{
      from: account,
      to: CONTRACT,
      data: '0x' + SEL.claim + pad(tokenId),
      value: '0x' + valueWei.toString(16),
    }]);
  }

  // Resolves to true if the transaction succeeded, false if it reverted
  async function waitForReceipt(hash, everyMs = 3000) {
    for (;;) {
      const receipt = await request('eth_getTransactionReceipt', [hash]);
      if (receipt) return BigInt(receipt.status) === 1n;
      await new Promise(r => setTimeout(r, everyMs));
    }
  }

  // Wallets report "the user said no" as error code 4001
  function wasRejected(error) {
    return !!error && (error.code === 4001 || error.code === 'ACTION_REJECTED');
  }

  const api = {
    CONTRACT, SEL, tokenIdOf, parseEth, formatEth,
    hasWallet, wallets, choose, chosenWallet, connect, onMainnet, switchToMainnet, priceOf, isClaimable, claim, waitForReceipt, wasRejected,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.NounClaim = api;
})();
