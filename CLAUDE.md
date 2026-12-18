# This Noun Does Not Exist

## Overview
Free explorer for Noun trait combinations that have never been minted. Same idea and layout as This Punk Does Not Exist, rebuilt for Nouns. Renders Nouns from art pulled from the Nouns contracts. The Claim button mints the Noun on screen as a TNDNE through the visitor's wallet. The contract is live on Ethereum mainnet at `0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50` (deployed 2026-12-11, verified on Sourcify, not audited; details in `contracts/deployments/mainnet.json`). The site's Claim button sends claims to it. Deploys to Vercel.

## Stack
- Vanilla HTML/CSS/JS + Vite build step
- Data pulled from the Nouns contracts by `scripts/build-data.js` and bundled as static JSON
- Vercel static hosting

## Key Files
- `public/js/app.js`: UI logic, selectors, randomize, claim popup (connect, price, tip, claim, pending, done), share URL, download (non-module, global IIFE)
- `public/js/renderer.js`: decodes run-length encoded 32x32 parts and builds the SVG, same order as the onchain SVGRenderer
- `public/js/claim.js`: wallet and contract calls for claiming (EIP-6963 wallet list with `window.ethereum` fallback, no libraries): wallet choice, token ID, `priceOf`, `isClaimable`, `claim`, receipt polling
- `public/skill.md`: the skill AI agents read to claim a Noun as their face (SKILL.md format). `skills/this-noun-does-not-exist/` is the same skill laid out for skill registries; the two copies must stay identical (a test checks)
- `public/llms.txt`, `public/agents/abi.json`, `public/agents/claim.mjs`: index for agents, minimal ABI, and a Node claim script that only reads until `--send`
- `public/data/names.json`: trait names by number without the art, written by `build-data.js` for agents choosing a Noun
- `api/face.js`: Vercel function. Picture of any Noun by token ID as SVG or PNG, also at `/face/<tokenId>.png` and `.svg` (rewrites in `vercel.json`)
- `api/stats.js`: Vercel function. `{ claimed }` from the contract's `totalSupply`, cached at the edge for a minute. The page shows it top left of the art area ("12,746 claimed", links to Etherscan); hidden if the call fails
- `public/js/generator.js`: random Noun, uniform per trait like NounsSeeder, re-rolls if it exists
- `public/js/lookup.js`: existence check by seed
- `css/style.css`: pixel art UI and responsive layout (full height desktop, full width mobile, flush bottom)
- `public/fonts/`: Silkscreen pixel font (OFL), self-hosted
- `public/data/traits.json`: palette, backgrounds, part art, trait names, source block
- `public/data/nouns.json`: every Noun ever minted as `[id, background, body, accessory, head, glasses]`, plus the list of burned IDs (burned Nouns count as existing)
- `public/docs/index.html`: about page, ending with Every Trait: each trait at its original 32x32 with its onchain index and name, drawn from `traits.json`
- `scripts/chain.js`: contract reader. Token -> descriptor -> art -> storage pages (SSTORE2 + raw DEFLATE), palette, backgrounds, and every Noun seed via Multicall3, all at one block
- `scripts/build-data.js`: runs the reader, adds trait names from `@nouns/assets`, writes the two JSON files
- `scripts/names-extra.json`: names for traits added onchain after `@nouns/assets` was last published, by index
- `scripts/mock-chain.js`: stand-in Ethereum node for tests
- `scripts/test-all.js`: test suite
- `.github/workflows/update-data.yml`: daily job that reruns `build-data.js` and commits the data if a new Noun or trait appeared (optional `RPC_URL` repo secret)

## TNDNE contract (`contracts/`, Foundry)
- Deployed: `0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50` on mainnet. Immutable: any change to `src/` means a new deployment, not an update
- `src/ThisNounDoesNotExist.sol`: ERC-721, no owner, not upgradeable
  - Token ID is the traits in decimal, three digits each: background, body, accessory, head, glasses (`1020095088014` = 1, 020, 095, 088, 014)
  - Registry of every Noun seed ever minted (burned included), filled by anyone with `sync()`. Claiming a registered combination reverts
  - Price per wallet: first claim free, then 0.001 ETH doubling each claim. Anything paid on top is a tip. `withdraw()` sends the balance to whatever address the payout ENS name (gami.eth) resolves to at that moment. It resolves through the ENS Universal Resolver `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`, which covers ENSv1 and ENSv2 names. Do not read the old ENSv1 registry: names migrated to ENSv2 show there as owned by the Graveyard with no resolver. The name is fixed at deploy (`PAYOUT_NODE`, `payoutName()`); if it does not resolve onchain, withdraw reverts and the money waits
  - Improvenance pixel: a claimed token whose traits a real Noun gets later is drawn with one red pixel bottom right. No anti-snipe rule, by choice
  - `sync()` emits ERC-4906 `MetadataUpdate` when a claimed token earns its pixel, so marketplaces refresh it. `traitImage(kind, index)` returns any trait's image bytes
  - `contractURI()` returns the collection description and a noggles picture, generated onchain. No royalties, by choice
  - `isClaimable(tokenId)` says whether a combination can be claimed right now (for agents and the site)
  - Art always comes from the current Nouns descriptor. Decompressed Nouns art pages are cached by the page's storage address (`cachePage()` for anyone, plus copies handed to the constructor for the pages too big to decompress in one transaction). Uncached art is read through the descriptor. If a future descriptor drops the functions used, `tokenURI` falls back to the descriptor's own `genericDataURI`
- `src/INouns.sol`: the Nouns interfaces it reads
- `script/Preloader.sol`, `script/Deploy.s.sol`: decompress and deploy the art copies, deploy the token, register every Noun (`forge script script/Deploy.s.sol --rpc-url mainnet --broadcast`; the payout name is gami.eth unless `PAYOUT_ENS` says otherwise, and the script refuses to deploy while the name does not resolve onchain)
- `test/ThisNounDoesNotExist.t.sol`: mainnet fork tests (`ETH_RPC_URL=... FORK_BLOCK=<recent block> forge test`)
- Libraries are not checked in: `forge install foundry-rs/forge-std@v1.16.1 OpenZeppelin/openzeppelin-contracts@v5.6.1` (same versions as TPDNE)

## Contracts
- NounsToken `0x9C8fF314C9Bc7F6e59A9d9225Fb22946427eDC03` (only hardcoded Nouns address)
- Multicall3 `0xcA11bde05977b3631167028862bE2a173976CA11`
- Descriptor and art addresses are looked up from the token
- RPC endpoints are listed at the top of `scripts/chain.js`, tried in order. `RPC_URL=...` puts your own first

## Build
- `pnpm dev`: Vite dev server (0.0.0.0:8080)
- `pnpm build`: Vite production build -> `dist/`
- Vercel runs `npx vite build`, output dir `dist/`

## Scripts
- `node scripts/build-data.js`: pull art and seeds from mainnet into `public/data/`
- `node scripts/test-all.js`: run test suite
- `node scripts/generate-og.js`: regenerate og.png

## Display
- Page background follows the Noun's background color (cool `d5d7e1`, warm `e1d7d5`)
- If the combo matches a real Noun: strikethrough on "Not", Noun ID with a link, green noggles icon, Claim disabled
- Randomize is the small square dice button. The black button is Claim, which opens a centred popup (free first claim, optional tip). Its button walks through Connect wallet, a wallet picker when the browser has more than one wallet, Switch to Ethereum, Claim, then links the transaction. Price and availability are read from the contract through the wallet; the site has no RPC of its own
- The robot button opens the For AI agents popup: a prompt to copy and give to an agent (for the Noun on screen, or letting the agent pick) and a link to the skill. The agent claims with its own wallet; the page does nothing onchain there
- Download button exports the Noun as a 3200px PNG
- Share URL uses trait names: `?background=cool&body=...&accessory=...&head=...&glasses=...`

## Naming
- Project naming: "This Noun Does Not Exist", "TNDNE"
