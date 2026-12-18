// Main application: ties together renderer, lookup and generator

(async function () {
  const display = document.getElementById('noun-display');
  const status = document.getElementById('status');
  const nounId = document.getElementById('noun-id');
  const randomizeBtn = document.getElementById('randomize-btn');
  const claimBtn = document.getElementById('claim-btn');
  const nounArea = document.querySelector('.noun-area');
  const logo = document.querySelector('.navbar-logo');
  const favicon = document.querySelector('link[rel="icon"]');
  const dlBtn = document.getElementById('download-btn');

  const CATEGORIES = NounLookup.CATEGORIES;
  const selects = CATEGORIES.map(cat => document.getElementById('select-' + cat));

  await NounLookup.initLookup();
  const traitsData = NounLookup.getTraitsData();

  // Populate selectors, sorted by name, value = onchain index
  CATEGORIES.forEach((cat, c) => {
    const order = traitsData.labels[cat].map((label, i) => ({ label, i }));
    if (cat !== 'background') order.sort((a, b) => a.label.localeCompare(b.label));
    for (const { label, i } of order) {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = label;
      selects[c].appendChild(opt);
    }
  });

  function getSeed() {
    return selects.map(sel => Number(sel.value));
  }

  function setSeed(seed) {
    seed.forEach((v, c) => { selects[c].value = v; });
  }

  function updateDisplay() {
    const seed = getSeed();
    const existingId = NounLookup.checkExists(seed);
    const exists = existingId !== null;
    const claimed = claimedHere.has(NounClaim.tokenIdOf(seed).toString());

    const existingSvg = display.querySelector('svg');
    if (existingSvg) existingSvg.remove();
    display.insertAdjacentHTML('afterbegin', NounRenderer.renderNoun(traitsData, seed));

    if (exists) {
      status.innerHTML = 'This Noun Does <span class="strikethrough">Not</span> Exist';
      // Burned Nouns were minted too, so they count. They have no page to link to.
      nounId.innerHTML = NounLookup.isBurned(existingId)
        ? `#${existingId} burned`
        : `#${existingId} <a href="https://nouns.wtf/noun/${existingId}" target="_blank" rel="noopener">View</a>`;
    } else {
      status.innerHTML = 'This Noun Does Not Exist';
      nounId.textContent = claimed ? 'claimed' : '';
    }
    // Only Nouns that don't exist can be claimed, and only once
    claimBtn.disabled = exists || claimed;

    const icon = exists ? '/favicon-exists.svg' : '/favicon.svg';
    logo.src = icon;
    favicon.href = icon;

    nounArea.style.background = '#' + traitsData.backgrounds[seed[0]];

    // Shareable URL
    const params = new URLSearchParams();
    CATEGORIES.forEach((cat, c) => params.set(cat, traitsData.slugs[cat][seed[c]]));
    try {
      history.replaceState(null, '', '?' + params.toString());
    } catch (e) {
      // Embedded previews may not allow URL changes
    }
  }

  function randomize() {
    setSeed(NounGenerator.generateRandomNoun(traitsData.counts, NounLookup.checkExists));
    updateDisplay();
  }

  for (const sel of selects) sel.addEventListener('change', updateDisplay);
  randomizeBtn.addEventListener('click', randomize);

  // Claim popup. Mints the Noun on screen as a TNDNE through the visitor's wallet.
  const modal = document.getElementById('claim-modal');
  const claimPreview = document.getElementById('claim-preview');
  const claimTitle = document.getElementById('claim-title');
  const claimSub = document.getElementById('claim-sub');
  const claimTotal = document.getElementById('claim-total');
  const claimConfirm = document.getElementById('claim-confirm');
  const claimNote = document.getElementById('claim-note');
  const tipCustom = document.getElementById('tip-custom');
  const tipButtons = [...modal.querySelectorAll('button.tip')];
  const claimForm = document.getElementById('claim-form');
  const walletList = document.getElementById('wallet-list');

  const BASE_PRICE = NounClaim.parseEth('0.001');
  const claimedHere = new Set(); // token IDs claimed from this page, as strings

  // --- How many claimed so far ---
  const claimedCount = document.getElementById('claimed-count');
  let claimedTotal = null;
  function showClaimedTotal() {
    if (claimedTotal === null) return;
    claimedCount.textContent = claimedTotal.toLocaleString('en-US') + ' claimed';
    claimedCount.hidden = false;
  }
  fetch('/api/stats').then(r => (r.ok ? r.json() : null)).then(s => {
    if (s && Number.isSafeInteger(s.claimed) && s.claimed >= 0) { claimedTotal = s.claimed; showClaimedTotal(); }
  }).catch(() => {});

  // Everything the popup shows comes from this
  const claim = {
    tokenId: 0n,
    account: null,   // connected wallet, once there is one
    price: null,     // what that wallet pays for this claim, in wei
    tip: 0n,
    phase: 'connect', // connect | choose | network | ready | unavailable | signing | pending | done
    hash: null,
    error: '',
  };

  function ordinal(n) {
    const tail = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
    return n + tail;
  }

  // The heading always sits on one line: shrink it if this text is wider than the box
  function setTitle(text) {
    claimTitle.textContent = text;
    claimTitle.style.fontSize = '';
    const range = document.createRange();
    range.selectNodeContents(claimTitle);
    const textWidth = range.getBoundingClientRect().width;
    const room = claimTitle.clientWidth;
    if (room > 0 && textWidth > room) {
      const size = parseFloat(getComputedStyle(claimTitle).fontSize);
      claimTitle.style.fontSize = Math.floor(size * room / textWidth * 10) / 10 + 'px';
    }
  }

  function txLink(label) {
    return `<a href="https://etherscan.io/tx/${claim.hash}" target="_blank" rel="noopener">${label}</a>`;
  }

  function renderClaim() {
    const { phase, price, tip } = claim;
    const busy = phase === 'signing' || phase === 'pending';
    const known = price !== null;
    const total = (known ? price : 0n) + tip;
    // Which claim this is for the wallet: free, then 0.001 ETH doubling
    const claimNumber = known && price > 0n ? (price / BASE_PRICE).toString(2).length + 1 : 1;
    const nextPrice = known ? (price > 0n ? price * 2n : BASE_PRICE) : BASE_PRICE;

    // Choosing a wallet takes over the popup: the list replaces the tip and total
    claimForm.hidden = phase === 'choose';
    walletList.hidden = phase !== 'choose';
    claimSub.hidden = phase === 'choose';
    if (phase === 'choose') return setTitle('Choose a wallet');

    if (phase === 'done') setTitle('Claimed');
    else if (phase === 'unavailable') setTitle('Already taken');
    else if (known && price > 0n) setTitle(`Claim for ${NounClaim.formatEth(price)} ETH`);
    else setTitle('First claim is free');

    if (phase === 'done') claimSub.textContent = 'This Noun is yours';
    else if (phase === 'unavailable') claimSub.textContent = 'Pick another Noun';
    else if (known && price > 0n) claimSub.textContent = `Your ${ordinal(claimNumber)} claim, plus gas`;
    else claimSub.textContent = 'You only pay gas';

    claimTotal.textContent = total > 0n ? NounClaim.formatEth(total) + ' ETH + gas' : 'Free + gas';

    const labels = {
      connect: NounClaim.hasWallet() ? 'Connect wallet' : 'No wallet found',
      network: 'Switch to Ethereum',
      ready: 'Claim',
      unavailable: 'Not available',
      signing: 'Confirm in wallet',
      pending: 'Claiming',
      done: 'Done',
    };
    claimConfirm.textContent = labels[phase];
    claimConfirm.disabled = busy || phase === 'unavailable' || (phase === 'connect' && !NounClaim.hasWallet());

    const locked = busy || phase === 'done' || phase === 'unavailable';
    for (const btn of tipButtons) btn.disabled = locked;
    tipCustom.disabled = locked;

    claimNote.classList.toggle('is-error', !!claim.error);
    if (claim.error) claimNote.textContent = claim.error;
    else if (phase === 'pending' || phase === 'done') claimNote.innerHTML = txLink('View transaction');
    else if (phase === 'connect' && !NounClaim.hasWallet()) claimNote.textContent = 'Open this page in a wallet browser';
    else claimNote.textContent = `Next claim ${NounClaim.formatEth(nextPrice)} ETH, then it doubles`;
  }

  function setTip(text, source) {
    const tip = NounClaim.parseEth(text);
    claim.tip = tip === null ? 0n : tip;
    for (const btn of tipButtons) btn.classList.toggle('is-on', btn === source);
    tipCustom.classList.toggle('is-on', source === tipCustom && tipCustom.value !== '');
    renderClaim();
  }

  // Ask the contract what this wallet pays and whether the Noun is still free to claim
  async function loadClaim() {
    if (!(await NounClaim.onMainnet())) {
      claim.phase = 'network';
      return;
    }
    const [price, free] = await Promise.all([NounClaim.priceOf(claim.account), NounClaim.isClaimable(claim.tokenId)]);
    claim.price = price;
    claim.phase = free ? 'ready' : 'unavailable';
  }

  function failed(e) {
    console.error(e);
    claim.error = NounClaim.wasRejected(e) ? 'Cancelled in wallet' : 'Something went wrong, try again';
  }

  // One button per wallet found in the browser
  function showWallets(wallets) {
    walletList.replaceChildren(...wallets.map(wallet => {
      const btn = document.createElement('button');
      btn.className = 'wallet';
      if (wallet.icon) {
        const img = document.createElement('img');
        img.src = wallet.icon;
        img.alt = '';
        btn.append(img);
      }
      const name = document.createElement('span');
      name.textContent = wallet.name;
      btn.append(name);
      btn.addEventListener('click', () => connectWith(wallet.id));
      return btn;
    }));
    claim.phase = 'choose';
    renderClaim();
    walletList.querySelector('button').focus();
  }

  async function connectWith(walletId) {
    NounClaim.choose(walletId);
    claim.phase = 'connect';
    claim.error = '';
    renderClaim();
    try {
      claim.account = await NounClaim.connect();
      await loadClaim();
    } catch (e) {
      failed(e);
    }
    renderClaim();
  }

  async function confirmClaim() {
    const { phase } = claim;
    claim.error = '';
    if (phase === 'done') return closeClaim();
    try {
      if (phase === 'connect') {
        // More than one wallet in the browser: the visitor picks. One: use it
        const wallets = NounClaim.wallets();
        if (wallets.length > 1) return showWallets(wallets);
        return connectWith(wallets[0].id);
      } else if (phase === 'network') {
        await NounClaim.switchToMainnet();
        await loadClaim();
      } else if (phase === 'ready') {
        // Read the price again right before paying, in case another claim landed meanwhile
        await loadClaim();
        if (claim.phase !== 'ready') return renderClaim();
        claim.phase = 'signing';
        renderClaim();
        claim.hash = await NounClaim.claim(claim.account, claim.tokenId, claim.price + claim.tip);
        claim.phase = 'pending';
        renderClaim();
        if (await NounClaim.waitForReceipt(claim.hash)) {
          claim.phase = 'done';
          claimedHere.add(claim.tokenId.toString());
          if (claimedTotal !== null) { claimedTotal += 1; showClaimedTotal(); }
          updateDisplay();
        } else {
          claim.phase = 'ready';
          claim.error = 'The claim did not go through';
        }
      }
    } catch (e) {
      if (claim.phase === 'signing') claim.phase = 'ready';
      failed(e);
    }
    renderClaim();
  }

  function openClaim() {
    const seed = getSeed();
    claimPreview.innerHTML = NounRenderer.renderNoun(traitsData, seed);
    claimPreview.style.background = '#' + traitsData.backgrounds[seed[0]];
    Object.assign(claim, { tokenId: NounClaim.tokenIdOf(seed), tip: 0n, hash: null, error: '', price: null });
    claim.phase = 'connect';
    tipCustom.value = '';
    setTip('0', tipButtons[0]);
    modal.hidden = false;
    renderClaim(); // again now that it is on screen and can be measured
    modal.querySelector('.modal-close').focus();
    // Already connected from an earlier claim: go straight to the price
    if (claim.account) loadClaim().catch(failed).then(renderClaim);
  }

  function closeClaim() {
    modal.hidden = true;
    claimBtn.focus();
  }

  claimBtn.addEventListener('click', openClaim);
  claimConfirm.addEventListener('click', confirmClaim);
  for (const el of modal.querySelectorAll('[data-close]')) el.addEventListener('click', closeClaim);
  for (const btn of tipButtons) btn.addEventListener('click', () => {
    tipCustom.value = '';
    setTip(btn.dataset.tip, btn);
  });
  tipCustom.addEventListener('input', () => {
    if (tipCustom.value === '') setTip('0', tipButtons[0]);
    else setTip(tipCustom.value, tipCustom);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !modal.hidden) closeClaim();
  });

  // For AI agents popup: a prompt the visitor copies and gives to their agent, which then claims with its own wallet
  const agentsModal = document.getElementById('agents-modal');
  const agentsBtn = document.getElementById('agents-btn');
  const agentsPreview = document.getElementById('agents-preview');
  const agentPrompt = document.getElementById('agent-prompt');
  const copyPrompt = document.getElementById('copy-prompt');
  const promptTabs = [...agentsModal.querySelectorAll('.prompt-tabs button')];
  const SKILL_URL = 'https://thisnoundoesnotexist.com/skill.md';
  let promptMode = 'this';

  function promptText(mode) {
    const seed = getSeed();
    const start = `Claim a Noun that does not exist as your face.\n\nRead ${SKILL_URL} and follow it.\n`;
    if (mode === 'pick') {
      return start +
        'Pick the traits that suit you, then claim from your own wallet on Ethereum mainnet.\n' +
        'The first claim per wallet is free. You only pay gas.\n' +
        'Tell me which Noun you chose and why.';
    }
    const names = CATEGORIES.map((cat, i) => traitsData.labels[cat][seed[i]]).join(', ');
    return start +
      `Claim token ID ${NounClaim.tokenIdOf(seed)} (${names}) from your own wallet on Ethereum mainnet.\n` +
      'The first claim per wallet is free. You only pay gas.\n' +
      'If it is no longer claimable, tell me before picking another.';
  }

  function setPromptMode(mode) {
    promptMode = mode;
    for (const btn of promptTabs) btn.classList.toggle('is-on', btn.dataset.mode === mode);
    agentPrompt.textContent = promptText(mode);
    copyPrompt.textContent = 'Copy prompt';
  }

  function openAgents() {
    const seed = getSeed();
    agentsPreview.innerHTML = NounRenderer.renderNoun(traitsData, seed);
    agentsPreview.style.background = '#' + traitsData.backgrounds[seed[0]];
    // A Noun that exists, or one already claimed here, cannot be handed to an agent to claim
    const taken = NounLookup.checkExists(seed) !== null || claimedHere.has(NounClaim.tokenIdOf(seed).toString());
    promptTabs[0].disabled = taken;
    setPromptMode(taken ? 'pick' : 'this');
    agentsModal.hidden = false;
    agentsModal.querySelector('.modal-close').focus();
  }

  function closeAgents() {
    agentsModal.hidden = true;
    agentsBtn.focus();
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      // Older and in-app browsers: copy through a selected text box
      const box = document.createElement('textarea');
      box.value = text;
      box.setAttribute('readonly', '');
      box.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(box);
      box.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { /* no clipboard at all */ }
      box.remove();
      return ok;
    }
  }

  agentsBtn.addEventListener('click', openAgents);
  for (const el of agentsModal.querySelectorAll('[data-close]')) el.addEventListener('click', closeAgents);
  for (const btn of promptTabs) btn.addEventListener('click', () => setPromptMode(btn.dataset.mode));
  copyPrompt.addEventListener('click', async () => {
    const ok = await copyText(agentPrompt.textContent);
    copyPrompt.textContent = ok ? 'Copied' : 'Select the text and copy';
    if (ok) setTimeout(() => { copyPrompt.textContent = 'Copy prompt'; }, 1600);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !agentsModal.hidden) closeAgents();
  });

  // Download Noun as PNG
  dlBtn.addEventListener('click', () => {
    const size = 3200;
    const canvas = document.getElementById('export-canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    const svg = NounRenderer.renderNoun(traitsData, getSeed());
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, 0, 0, size, size);
      URL.revokeObjectURL(url);
      const link = document.createElement('a');
      link.download = 'noun.png';
      link.href = canvas.toDataURL('image/png');
      link.click();
    };
    img.src = url;
  });

  // Restore Noun from URL params. Needs all five traits.
  function loadFromURL() {
    const params = new URLSearchParams(window.location.search);
    const seed = [];
    for (const cat of CATEGORIES) {
      const slug = params.get(cat);
      if (slug === null) return false;
      const idx = traitsData.slugs[cat].indexOf(slug.toLowerCase());
      if (idx < 0) return false;
      seed.push(idx);
    }
    setSeed(seed);
    return true;
  }

  if (loadFromURL()) updateDisplay();
  else randomize();
})();
