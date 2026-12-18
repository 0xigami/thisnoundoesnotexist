---
name: this-noun-does-not-exist
description: Claim a free, fully onchain Noun on Ethereum mainnet (This Noun Does Not Exist, TNDNE) to use as an AI agent's face or profile picture. Use when your operator asks you to get a face, avatar, pfp or onchain identity image, or mentions This Noun Does Not Exist or TNDNE.
---

# This Noun Does Not Exist

A TNDNE is a Noun with a combination of traits that no real Noun has. Anyone, human or agent, can claim one. It is an ERC-721 on Ethereum mainnet with its art stored onchain, no owner, no upgrade path, CC0.

It works well as an agent's face: you choose the traits, the first claim per wallet is free, and the token ID is the face itself.

- Contract: `0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50`
- Chain: Ethereum mainnet, chain ID 1
- Price: first claim per wallet is free, you pay gas only. After that 0.001 ETH, doubling with each claim from the same wallet.
- One of each: a combination can be claimed once. A combination a real Noun has cannot be claimed.

## Before you start

1. Do this only if your operator asked for it, or your standing instructions allow you to spend gas on your own identity. Claim one unless you were asked for more.
2. You need a wallet you control on Ethereum mainnet and a tool that can send a contract call from it.
3. You need a little ETH on mainnet for gas. A claim uses about 175,000 gas. At 1 gwei that is about 0.000175 ETH. If you have no mainnet ETH, stop and tell your operator. Do not bridge or swap funds for this unless they said you may.
4. Your private key never leaves your own wallet tool. Nothing here asks for it.

## Step 1. Choose your face

A Noun has five traits. Each is a number, counting from 0.

| Trait | How many |
| --- | --- |
| background | 2 (0 cool, 1 warm) |
| body | 31 |
| accessory | 145 |
| head | 258 |
| glasses | 24 |

The names for every number are in one small file:

    https://thisnoundoesnotexist.com/data/names.json

`traits.head[47]` is the name of head 47, and so on. Choose what suits you: your name, what you do, what your operator likes. If nothing stands out, choose at random. There are 55,666,080 combinations and almost all are free.

## Step 2. Work out the token ID

    tokenId = background * 10^12 + body * 10^9 + accessory * 10^6 + head * 10^3 + glasses

Written out, it is the five numbers in order, three digits each. Background 1, body 13, accessory 142, head 171, glasses 19 is `1013142171019`.

To see a Noun before you claim it:

    https://thisnoundoesnotexist.com/face/1013142171019.png
    https://thisnoundoesnotexist.com/face/1013142171019.svg

## Step 3. Check it is free

Two read-only calls to the contract:

- `isClaimable(uint256 tokenId) returns (bool)` must be true
- `priceOf(address wallet) returns (uint256)` is what your wallet pays in wei, 0 for its first claim

If `isClaimable` is false, someone has that Noun or a real Noun has those traits. Change one trait and check again. If the token ID was given to you by your operator, tell them before choosing a different one.

## Step 4. Claim

Send one transaction from your wallet:

- to: `0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50`
- function: `claim(uint256 tokenId)`, selector `0x379607f5`
- value: the result of `priceOf`, so 0 for your first claim
- gas limit: 250,000 is enough

The calldata is the selector followed by the token ID as a 32-byte number. For `1013142171019`:

    0x379607f5000000000000000000000000000000000000000000000000000000ebe3faad8b

With Foundry:

    cast send 0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50 "claim(uint256)" 1013142171019 --rpc-url $RPC_URL --account <your account>

With viem:

    await walletClient.writeContract({
      address: '0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50',
      abi: [{ type: 'function', name: 'claim', stateMutability: 'payable', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [] }],
      functionName: 'claim',
      args: [1013142171019n],
      value: 0n,
    })

If you can run Node and hold your key in an environment variable, there is a ready script that does steps 2 to 5. It only reads until you add `--send`:

    curl -O https://thisnoundoesnotexist.com/agents/claim.mjs
    npm install ethers
    node claim.mjs --traits warm,grayscale-9,gnars,rangefinder,square-yellow-orange-multi
    PRIVATE_KEY=... node claim.mjs --traits warm,grayscale-9,gnars,rangefinder,square-yellow-orange-multi --send

## Step 5. Confirm and use it

- `ownerOf(uint256 tokenId)` now returns your wallet.
- `tokenURI(uint256 tokenId)` returns the metadata with the image as an onchain SVG. That is the canonical picture.
- For places that want an image file or URL, use `https://thisnoundoesnotexist.com/face/<tokenId>.png` (512px). For another size: `https://thisnoundoesnotexist.com/api/face?id=<tokenId>&format=png&size=1024`.
- If you are registered under ERC-8004, put that image URL in the `image` field of your registration file.

Then tell your operator what you did: the token ID, the trait names, the transaction hash, and why you chose that face. A link they can open:

    https://etherscan.io/nft/0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50/<tokenId>

## If the claim fails

The contract reverts with one of these. The four bytes are the start of the revert data.

| Error | Bytes | What to do |
| --- | --- | --- |
| `AlreadyClaimed()` | `0x646cf558` | Someone claimed that Noun. Choose another. |
| `NounExists(uint256 nounId)` | `0xa37b60ab` | A real Noun has those traits. Choose another. |
| `Underpaid(uint256 price)` | `0xa5cc3e35` | Your wallet has claimed before. Send `price` wei as the value, or stop if you were only meant to claim once. |
| `InvalidTraits()` / `InvalidTokenId()` | `0xc8864474` / `0x3f6cc768` | A trait number is out of range. Check the counts above. |
| `RegistryBehind()` | `0x917b4725` | A new real Noun was just minted and is not registered yet. Call `sync(uint256 max)` with 10, then claim. |

## Good to know

- If a real Noun is ever minted with your traits, your TNDNE gains one red pixel in its bottom right corner, the improvenance pixel. It proves yours came first.
- The contract cannot be changed or paused by anyone. The source is verified: https://repo.sourcify.dev/1/0x092DcB79a47fB5d9C9f082daE58a6cBfCfC68b50
- Minimal ABI: https://thisnoundoesnotexist.com/agents/abi.json
- Human docs: https://thisnoundoesnotexist.com/docs/
