// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {
    INounsToken,
    INounsDescriptor,
    INounsArt,
    IInflator,
    ISVGRenderer,
    IUniversalResolver,
    IENSResolver
} from "./INouns.sol";

/// @title This Noun Does Not Exist
/// @notice Claim a Noun trait combination that has never been minted. Fully onchain, no owner, not upgradeable.
/// @dev
/// - The token ID is the Noun: background, body, accessory, head and glasses as three decimal digits each.
///   1020095088014 is background 1, body 020, accessory 095, head 088, glasses 014.
/// - A registry of every Noun seed ever minted (burned Nouns included) is filled from NounsToken by anyone.
///   A combination that is in the registry cannot be claimed.
/// - If a real Noun is minted later with the traits of a claimed token, that token is drawn with one red
///   pixel in its bottom right corner: the improvenance pixel.
/// - Art is always the art of the current Nouns descriptor. Decompressed copies of Nouns art pages are
///   cached by the address of the page they came from, so a cached page can never go stale. Anything not
///   cached is read through the Nouns descriptor.
contract ThisNounDoesNotExist is ERC721 {
    using Strings for uint256;

    // -------------------------------------------------------------------------
    // Constants
    // -------------------------------------------------------------------------

    /// @notice The Nouns token. Seeds, burns and the current descriptor are read from it.
    INounsToken public immutable NOUNS;

    /// @notice The ENS Universal Resolver, the entry point for resolving any ENS name (ENSv1 and ENSv2).
    IUniversalResolver public constant ENS = IUniversalResolver(0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe);

    /// @notice Namehash of the ENS name that receives everything paid to this contract. Fixed at deploy.
    ///         Payments go to whatever address the name points to when withdraw() is called, so whoever
    ///         controls the name chooses where they go. Nothing else about this contract can be changed.
    bytes32 public immutable PAYOUT_NODE;

    /// @notice Price of a wallet's second claim. Doubles with every claim after that. The first is free.
    uint256 public constant BASE_PRICE = 0.001 ether;

    /// @dev Each trait takes three decimal digits of the token ID.
    uint256 private constant RADIX = 1000;
    uint256 private constant MAX_TOKEN_ID = RADIX ** 5;

    /// @dev Nouns registered inside a claim before it gives up and asks for sync() first.
    uint256 private constant SYNC_PER_CLAIM = 32;

    /// @dev Bytes of page data per cache contract (EIP-170 allows 24576 bytes of code, one is the STOP prefix).
    uint256 private constant CHUNK = 24_000;

    string private constant SVG_OPEN =
        '<svg width="320" height="320" viewBox="0 0 320 320" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges">';
    string private constant COLLECTION_DESCRIPTION = "Nouns that do not exist. Fully onchain. CC0.";
    /// @dev One Noun pixel is 10 units. Bottom right corner.
    string private constant IMPROVENANCE_PIXEL = '<rect width="10" height="10" x="310" y="310" fill="#ff0000" />';

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------

    /// @notice The first Noun ID that is not in the registry yet.
    uint256 public nextNounId;

    /// @notice Number of tokens claimed.
    uint256 public totalSupply;

    /// @notice Number of claims made by a wallet.
    mapping(address => uint256) public claims;

    /// @dev The payout name in DNS encoding, as the Universal Resolver takes it. Written once, in the
    ///      constructor. PAYOUT_NODE is its namehash.
    bytes private _payoutName;

    /// @dev Token ID (the packed traits) => lowest Noun ID with those traits, plus one. Zero if none.
    mapping(uint256 => uint256) private _nounOf;

    /// @dev Nouns art page pointer => contracts holding that page decompressed, CHUNK bytes each.
    mapping(address => address[]) private _cache;

    // -------------------------------------------------------------------------
    // Types, events, errors
    // -------------------------------------------------------------------------

    enum Kind {
        Body,
        Accessory,
        Head,
        Glasses
    }

    /// @notice A Nouns art page decompressed ahead of deploy.
    struct Preload {
        address pointer; // the Nouns storage page this is a copy of
        address[] chunks; // contracts holding the decompressed page, each prefixed with a STOP byte
    }

    event Claimed(address indexed claimer, uint256 indexed tokenId, uint256 paid);
    event NounsRegistered(uint256 nextNounId);
    event PageCached(address indexed pointer, uint256 chunks);
    /// @dev ERC-4906. Tells marketplaces to fetch a token's metadata again.
    event MetadataUpdate(uint256 _tokenId);

    error InvalidTokenId();
    error InvalidTraits();
    error RegistryBehind();
    error NounExists(uint256 nounId);
    error AlreadyClaimed();
    error Underpaid(uint256 price);
    error AlreadyCached();
    error BadPreload();
    error InflateFailed();
    error BadPayoutName();
    error PayoutUnset();
    error WithdrawFailed();

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    /// @param nouns The Nouns token.
    /// @param payoutDnsName The ENS name that receives everything paid to this contract, DNS-encoded:
    ///        each label behind its length, then a zero byte. "gami.eth" is 0x0467616d690365746800.
    /// @param preloads Decompressed copies of Nouns art pages that are too large to decompress inside one
    ///        transaction. They are trusted as given: check them with cachedPage() against what the Nouns
    ///        Inflator returns for the same page.
    constructor(INounsToken nouns, bytes memory payoutDnsName, Preload[] memory preloads)
        ERC721("This Noun Does Not Exist", "TNDNE")
    {
        NOUNS = nouns;
        PAYOUT_NODE = _namehash(payoutDnsName, 0);
        if (PAYOUT_NODE == bytes32(0)) revert BadPayoutName();
        _payoutName = payoutDnsName;

        for (uint256 i; i < preloads.length; ++i) {
            Preload memory p = preloads[i];
            uint256 n = p.chunks.length;
            if (p.pointer == address(0) || n == 0 || _cache[p.pointer].length != 0) revert BadPreload();
            for (uint256 c; c < n; ++c) {
                uint256 size = p.chunks[c].code.length;
                // Every chunk but the last is exactly full
                if (size < 2 || size > CHUNK + 1 || (c + 1 < n && size != CHUNK + 1)) revert BadPreload();
                _cache[p.pointer].push(p.chunks[c]);
            }
            emit PageCached(p.pointer, n);
        }
    }

    // -------------------------------------------------------------------------
    // Token ID
    // -------------------------------------------------------------------------

    /// @notice The token ID for a set of traits.
    function tokenIdOf(uint256 background, uint256 body, uint256 accessory, uint256 head, uint256 glasses)
        public
        pure
        returns (uint256)
    {
        if (background >= RADIX || body >= RADIX || accessory >= RADIX || head >= RADIX || glasses >= RADIX) {
            revert InvalidTraits();
        }
        return (((background * RADIX + body) * RADIX + accessory) * RADIX + head) * RADIX + glasses;
    }

    /// @notice The traits written in a token ID.
    function traitsOf(uint256 tokenId)
        public
        pure
        returns (uint256 background, uint256 body, uint256 accessory, uint256 head, uint256 glasses)
    {
        if (tokenId >= MAX_TOKEN_ID) revert InvalidTokenId();
        glasses = tokenId % RADIX;
        tokenId /= RADIX;
        head = tokenId % RADIX;
        tokenId /= RADIX;
        accessory = tokenId % RADIX;
        tokenId /= RADIX;
        body = tokenId % RADIX;
        background = tokenId / RADIX;
    }

    // -------------------------------------------------------------------------
    // Registry of real Nouns
    // -------------------------------------------------------------------------

    /// @notice Register up to `max` Nouns that have been minted since the last call. Anyone can call this.
    /// @return registered How many Nouns were added.
    function sync(uint256 max) public returns (uint256 registered) {
        uint256 id = nextNounId;
        while (registered < max && _wasMinted(id)) {
            (bool ok, uint256 key) = _seedKey(id);
            // Keep the lowest Noun ID if two Nouns share their traits
            if (ok && _nounOf[key] == 0) {
                _nounOf[key] = id + 1;
                // A claimed token just earned its improvenance pixel: its image has changed
                if (_ownerOf(key) != address(0)) emit MetadataUpdate(key);
            }
            ++id;
            ++registered;
        }
        if (registered != 0) {
            nextNounId = id;
            emit NounsRegistered(id);
        }
    }

    /// @notice True when every minted Noun is in the registry.
    function synced() public view returns (bool) {
        return !_wasMinted(nextNounId);
    }

    /// @notice The real Noun with the traits of `tokenId`, if there is one. Burned Nouns count.
    /// @dev For a claimed token a match can only be a Noun minted after the claim, because claiming a
    ///      combination that is already a Noun reverts. Also looks at Nouns not registered yet.
    function nounWithTraits(uint256 tokenId) public view returns (bool exists, uint256 nounId) {
        uint256 stored = _nounOf[tokenId];
        if (stored != 0) return (true, stored - 1);
        for (uint256 id = nextNounId; _wasMinted(id); ++id) {
            (bool ok, uint256 key) = _seedKey(id);
            if (ok && key == tokenId) return (true, id);
        }
    }

    /// @dev Noun IDs are handed out in order and never reused. A Noun that exists has an owner. A burned
    ///      Noun keeps its seed. The one blind spot, a burned Noun whose seed is all zeros, is covered by
    ///      also looking one ID ahead.
    function _wasMinted(uint256 id) private view returns (bool) {
        return _hasSeedOrOwner(id) || _hasSeedOrOwner(id + 1);
    }

    function _hasSeedOrOwner(uint256 id) private view returns (bool) {
        (uint48 a, uint48 b, uint48 c, uint48 d, uint48 e) = NOUNS.seeds(id);
        if ((a | b | c | d | e) != 0) return true;
        try NOUNS.ownerOf(id) returns (address) {
            return true;
        } catch {
            return false;
        }
    }

    /// @dev The registry key of a Noun is the token ID with the same traits. A Noun with a trait index of
    ///      1000 or more has no token ID and is skipped.
    function _seedKey(uint256 nounId) private view returns (bool ok, uint256 key) {
        (uint48 a, uint48 b, uint48 c, uint48 d, uint48 e) = NOUNS.seeds(nounId);
        if (a >= RADIX || b >= RADIX || c >= RADIX || d >= RADIX || e >= RADIX) return (false, 0);
        return (true, tokenIdOf(a, b, c, d, e));
    }

    // -------------------------------------------------------------------------
    // Claim
    // -------------------------------------------------------------------------

    /// @notice True if `tokenId` can be claimed right now: its traits exist, no Noun has ever had them,
    ///         and nobody has claimed it. Handy for agents and apps picking a Noun before they claim.
    function isClaimable(uint256 tokenId) external view returns (bool) {
        if (tokenId >= MAX_TOKEN_ID || _ownerOf(tokenId) != address(0)) return false;
        (uint256 background, uint256 body, uint256 accessory, uint256 head, uint256 glasses) = traitsOf(tokenId);
        INounsDescriptor descriptor = NOUNS.descriptor();
        if (
            background >= descriptor.backgroundCount() || body >= descriptor.bodyCount()
                || accessory >= descriptor.accessoryCount() || head >= descriptor.headCount()
                || glasses >= descriptor.glassesCount()
        ) return false;
        (bool exists,) = nounWithTraits(tokenId);
        return !exists;
    }

    /// @notice What `wallet` has to pay for its next claim. Zero for the first one.
    function priceOf(address wallet) public view returns (uint256) {
        uint256 n = claims[wallet];
        if (n == 0) return 0;
        // 0.001 ETH doubled 64 times is already more ETH than exists
        if (n > 64) return type(uint256).max;
        return BASE_PRICE << (n - 1);
    }

    /// @notice Claim the Noun written in `tokenId`. The first claim of a wallet is free, every later one
    ///         costs double the one before, starting at BASE_PRICE. Anything paid on top is a tip.
    function claim(uint256 tokenId) external payable {
        (uint256 background, uint256 body, uint256 accessory, uint256 head, uint256 glasses) = traitsOf(tokenId);

        INounsDescriptor descriptor = NOUNS.descriptor();
        if (
            background >= descriptor.backgroundCount() || body >= descriptor.bodyCount()
                || accessory >= descriptor.accessoryCount() || head >= descriptor.headCount()
                || glasses >= descriptor.glassesCount()
        ) revert InvalidTraits();

        // The registry has to know every Noun before it can say this one does not exist
        sync(SYNC_PER_CLAIM);
        if (!synced()) revert RegistryBehind();

        uint256 stored = _nounOf[tokenId];
        if (stored != 0) revert NounExists(stored - 1);
        if (_ownerOf(tokenId) != address(0)) revert AlreadyClaimed();

        uint256 price = priceOf(msg.sender);
        if (msg.value < price) revert Underpaid(price);

        ++claims[msg.sender];
        ++totalSupply;
        _mint(msg.sender, tokenId);

        emit Claimed(msg.sender, tokenId, msg.value);
    }

    /// @notice The payout name in DNS encoding.
    function payoutName() external view returns (bytes memory) {
        return _payoutName;
    }

    /// @notice The address the payout name points to right now. Zero if the name does not resolve onchain.
    function payout() public view returns (address) {
        if (address(ENS).code.length == 0) return address(0);
        try ENS.resolve(_payoutName, abi.encodeCall(IENSResolver.addr, (PAYOUT_NODE))) returns (
            bytes memory result, address
        ) {
            if (result.length != 32) return address(0);
            return address(uint160(uint256(bytes32(result))));
        } catch {
            // No resolver, no address record, or a name that only resolves offchain
            return address(0);
        }
    }

    /// @dev Namehash of a DNS-encoded name, from the label at `offset` to the end.
    function _namehash(bytes memory name, uint256 offset) private pure returns (bytes32) {
        if (offset >= name.length) revert BadPayoutName();
        uint256 length = uint8(name[offset]);
        if (length == 0) {
            if (offset + 1 != name.length) revert BadPayoutName();
            return bytes32(0);
        }
        if (offset + 1 + length >= name.length) revert BadPayoutName();
        bytes32 label;
        assembly ("memory-safe") {
            label := keccak256(add(add(name, 0x21), offset), length)
        }
        return keccak256(abi.encodePacked(_namehash(name, offset + 1 + length), label));
    }

    /// @notice Send everything this contract holds to the payout name's address. Anyone can call this.
    /// @dev If the name does not resolve, nothing moves: the balance waits here until it does.
    function withdraw() external {
        address to = payout();
        if (to == address(0)) revert PayoutUnset();
        (bool ok,) = to.call{value: address(this).balance}("");
        if (!ok) revert WithdrawFailed();
    }

    // -------------------------------------------------------------------------
    // Art cache
    // -------------------------------------------------------------------------

    /// @notice Decompress one page of Nouns art with the Nouns Inflator and keep the result, so tokens that
    ///         use it can be drawn cheaply. Anyone can call this. Nothing is trusted: the data comes from
    ///         the Nouns contracts inside this call.
    /// @param kind Which trait the page belongs to.
    /// @param pageIndex The page's position in that trait's list of storage pages.
    function cachePage(Kind kind, uint256 pageIndex) external {
        INounsArt art = NOUNS.descriptor().art();
        INounsArt.NounArtStoragePage memory page = _trait(art, kind).storagePages[pageIndex];
        if (_cache[page.pointer].length != 0) revert AlreadyCached();

        // SSTORE2: the data sits behind a STOP byte
        bytes memory compressed = _codeRead(page.pointer, 0, page.pointer.code.length - 1);
        (uint8 err, bytes memory data) = art.inflator().puff(compressed, page.decompressedLength);
        if (err != 0 || data.length != page.decompressedLength || data.length == 0) revert InflateFailed();

        address[] storage chunks = _cache[page.pointer];
        for (uint256 start; start < data.length; start += CHUNK) {
            uint256 size = data.length - start;
            if (size > CHUNK) size = CHUNK;
            chunks.push(_codeWrite(data, start, size));
        }
        emit PageCached(page.pointer, chunks.length);
    }

    /// @notice The image of one trait, in the Nouns run-length format, as the current Nouns descriptor
    ///         defines it. Read from the cache when its page is cached.
    function traitImage(Kind kind, uint256 index) external view returns (bytes memory) {
        INounsDescriptor descriptor = NOUNS.descriptor();
        return _image(descriptor, descriptor.art(), kind, index);
    }

    /// @notice The decompressed copy held for a Nouns art page. Empty if the page is not cached.
    function cachedPage(address pointer) external view returns (bytes memory data) {
        address[] storage chunks = _cache[pointer];
        uint256 n = chunks.length;
        if (n == 0) return data;
        return _cacheRead(chunks, 0, (n - 1) * CHUNK + chunks[n - 1].code.length - 1);
    }

    /// @notice True if the page is cached.
    function isCached(address pointer) external view returns (bool) {
        return _cache[pointer].length != 0;
    }

    function _trait(INounsArt art, Kind kind) private view returns (INounsArt.Trait memory) {
        if (kind == Kind.Body) return art.getBodiesTrait();
        if (kind == Kind.Accessory) return art.getAccessoriesTrait();
        if (kind == Kind.Head) return art.getHeadsTrait();
        return art.getGlassesTrait();
    }

    /// @dev One image of one trait. From the cache if its page is cached, otherwise from the descriptor,
    ///      which decompresses the whole page to answer.
    function _image(INounsDescriptor descriptor, INounsArt art, Kind kind, uint256 index)
        private
        view
        returns (bytes memory)
    {
        INounsArt.NounArtStoragePage[] memory pages = _trait(art, kind).storagePages;
        uint256 first;
        for (uint256 i; i < pages.length; ++i) {
            uint256 count = pages[i].imageCount;
            if (index < first + count) {
                address[] storage chunks = _cache[pages[i].pointer];
                if (chunks.length != 0) return _cachedImage(chunks, index - first);
                break;
            }
            first += count;
        }

        if (kind == Kind.Body) return descriptor.bodies(index);
        if (kind == Kind.Accessory) return descriptor.accessories(index);
        if (kind == Kind.Head) return descriptor.heads(index);
        return descriptor.glasses(index);
    }

    /// @dev A page is abi.encode(bytes[]): a word pointing at the array, the array length, one offset per
    ///      image counted from the first offset, then each image as its length followed by its bytes.
    function _cachedImage(address[] storage chunks, uint256 index) private view returns (bytes memory) {
        uint256 offset = uint256(bytes32(_cacheRead(chunks, 0x40 + index * 0x20, 0x20)));
        uint256 length = uint256(bytes32(_cacheRead(chunks, 0x40 + offset, 0x20)));
        return _cacheRead(chunks, 0x60 + offset, length);
    }

    function _cacheRead(address[] storage chunks, uint256 start, uint256 length)
        private
        view
        returns (bytes memory out)
    {
        out = new bytes(length);
        uint256 done;
        while (done < length) {
            uint256 position = start + done;
            uint256 inChunk = position % CHUNK;
            uint256 size = CHUNK - inChunk;
            if (size > length - done) size = length - done;
            address chunk = chunks[position / CHUNK];
            assembly ("memory-safe") {
                extcodecopy(chunk, add(add(out, 0x20), done), add(inChunk, 1), size)
            }
            done += size;
        }
    }

    /// @dev Read `length` bytes of the data stored at `pointer`, skipping the STOP prefix.
    function _codeRead(address pointer, uint256 start, uint256 length) private view returns (bytes memory out) {
        out = new bytes(length);
        assembly ("memory-safe") {
            extcodecopy(pointer, add(out, 0x20), add(start, 1), length)
        }
    }

    /// @dev Deploy a contract whose code is a STOP byte followed by data[start : start + size].
    function _codeWrite(bytes memory data, uint256 start, uint256 size) private returns (address pointer) {
        bytes memory slice = new bytes(size);
        assembly ("memory-safe") {
            mcopy(add(slice, 0x20), add(add(data, 0x20), start), size)
        }
        // PUSH2 size, DUP1, PUSH1 10, RETURNDATASIZE, CODECOPY, RETURNDATASIZE, RETURN, then the code
        bytes memory init = abi.encodePacked(hex"61", uint16(size + 1), hex"80600a3d393df3", hex"00", slice);
        assembly ("memory-safe") {
            pointer := create(0, add(init, 0x20), mload(init))
        }
        if (pointer == address(0)) revert InflateFailed();
    }

    // -------------------------------------------------------------------------
    // Rendering
    // -------------------------------------------------------------------------

    /// @notice The SVG of any valid trait combination, claimed or not. Without the improvenance pixel it is
    ///         the exact SVG the Nouns descriptor makes for the same seed.
    function svg(uint256 tokenId) public view returns (string memory) {
        (bool matched,) = nounWithTraits(tokenId);
        return _svg(tokenId, matched && _ownerOf(tokenId) != address(0));
    }

    function _svg(uint256 tokenId, bool pixel) private view returns (string memory) {
        (uint256 background, uint256 body, uint256 accessory, uint256 head, uint256 glasses) = traitsOf(tokenId);
        INounsDescriptor descriptor = NOUNS.descriptor();
        INounsArt art = descriptor.art();

        // Same order as the Nouns descriptor: body, accessory, head, glasses
        ISVGRenderer.Part[] memory parts = new ISVGRenderer.Part[](4);
        parts[0] = _part(descriptor, art, Kind.Body, body);
        parts[1] = _part(descriptor, art, Kind.Accessory, accessory);
        parts[2] = _part(descriptor, art, Kind.Head, head);
        parts[3] = _part(descriptor, art, Kind.Glasses, glasses);

        return string.concat(
            SVG_OPEN,
            '<rect width="100%" height="100%" fill="#',
            descriptor.backgrounds(background),
            '" />',
            descriptor.renderer().generateSVGParts(parts),
            pixel ? IMPROVENANCE_PIXEL : "",
            "</svg>"
        );
    }

    function _part(INounsDescriptor descriptor, INounsArt art, Kind kind, uint256 index)
        private
        view
        returns (ISVGRenderer.Part memory)
    {
        bytes memory image = _image(descriptor, art, kind, index);
        // The first byte of an image names its palette
        // forge-lint: disable-next-line(unsafe-typecast)
        return ISVGRenderer.Part({image: image, palette: art.palettes(uint8(image[0]))});
    }

    /// @dev Called through `this` so tokenURI can catch a failure.
    function renderForTokenURI(uint256 tokenId, bool pixel) external view returns (string memory) {
        return _svg(tokenId, pixel);
    }

    /// @notice Collection metadata, generated onchain (ERC-7572).
    function contractURI() external pure returns (string memory) {
        // Noggles on the cool Nouns background
        string memory picture = string.concat(
            SVG_OPEN,
            '<rect width="100%" height="100%" fill="#d5d7e1" />',
            '<path fill="#ff0000" d="M80 112h96v96H80zM192 112h96v96h-96zM32 144h48v16H32zM32 160h16v32H32zM176 144h16v16h-16z" />',
            '<path fill="#fff" d="M96 128h32v64H96zM208 128h32v64h-32z" />',
            '<path fill="#000" d="M128 128h32v64h-32zM240 128h32v64h-32z" />',
            "</svg>"
        );
        return string.concat(
            "data:application/json;base64,",
            Base64.encode(
                bytes(
                    string.concat(
                        '{"name":"This Noun Does Not Exist","description":"',
                        COLLECTION_DESCRIPTION,
                        '","image":"data:image/svg+xml;base64,',
                        Base64.encode(bytes(picture)),
                        '"}'
                    )
                )
            )
        );
    }

    /// @dev ERC-721, plus ERC-4906 for the metadata refresh signal.
    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == bytes4(0x49064906) || super.supportsInterface(interfaceId);
    }

    /// @notice Metadata and image, generated onchain.
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        (uint256 background, uint256 body, uint256 accessory, uint256 head, uint256 glasses) = traitsOf(tokenId);
        (bool matched, uint256 nounId) = nounWithTraits(tokenId);

        string memory name = string.concat("This Noun Does Not Exist ", tokenId.toString());
        string memory description = matched
            ? string.concat(
                "A Noun that did not exist when it was claimed. Noun ",
                nounId.toString(),
                " was minted with the same traits later, which earned this token its improvenance pixel."
            )
            : "A Noun that does not exist.";

        try this.renderForTokenURI(tokenId, matched) returns (string memory image) {
            string memory attributes = string.concat(
                '[{"trait_type":"Background","value":',
                background.toString(),
                '},{"trait_type":"Body","value":',
                body.toString(),
                '},{"trait_type":"Accessory","value":',
                accessory.toString(),
                '},{"trait_type":"Head","value":',
                head.toString(),
                '},{"trait_type":"Glasses","value":',
                glasses.toString(),
                '},{"trait_type":"Improvenance","value":"',
                matched ? string.concat("Noun ", nounId.toString()) : "None",
                '"}]'
            );
            return string.concat(
                "data:application/json;base64,",
                Base64.encode(
                    bytes(
                        string.concat(
                            '{"name":"',
                            name,
                            '","description":"',
                            description,
                            '","attributes":',
                            attributes,
                            ',"image":"data:image/svg+xml;base64,',
                            Base64.encode(bytes(image)),
                            '"}'
                        )
                    )
                )
            );
        } catch {
            // A future Nouns descriptor may drop the functions used above. Every descriptor the Nouns
            // token can point to must still draw a seed, so let it. No pixel in that case.
            // Every trait is below 1000, so the casts cannot truncate
            // forge-lint: disable-start(unsafe-typecast)
            INounsDescriptor.Seed memory seed = INounsDescriptor.Seed({
                background: uint48(background),
                body: uint48(body),
                accessory: uint48(accessory),
                head: uint48(head),
                glasses: uint48(glasses)
            });
            // forge-lint: disable-end(unsafe-typecast)
            return NOUNS.descriptor().genericDataURI(name, description, seed);
        }
    }
}
