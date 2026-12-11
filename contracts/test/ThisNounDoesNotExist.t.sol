// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {INounsToken, INounsDescriptor, INounsArt} from "../src/INouns.sol";
import {ThisNounDoesNotExist} from "../src/ThisNounDoesNotExist.sol";
import {Preloader} from "../script/Preloader.sol";

interface INounsSeeder {
    function generateSeed(uint256 nounId, INounsDescriptor descriptor)
        external
        view
        returns (INounsDescriptor.Seed memory);
}

interface INounsTokenFull is INounsToken {
    function mint() external returns (uint256);
    function burn(uint256 nounId) external;
    function minter() external view returns (address);
    function seeder() external view returns (INounsSeeder);
}

interface IDescriptorAdmin {
    function owner() external view returns (address);
    function addHeads(bytes calldata encodedCompressed, uint80 decompressedLength, uint16 imageCount) external;
    function headCount() external view returns (uint256);
}

/// @notice Runs against a mainnet fork: the real Nouns token, descriptor, art, inflator and renderer.
///   ETH_RPC_URL=... FORK_BLOCK=... forge test
contract ThisNounDoesNotExistTest is Test {
    INounsTokenFull constant NOUNS = INounsTokenFull(0x9C8fF314C9Bc7F6e59A9d9225Fb22946427eDC03);

    ThisNounDoesNotExist tndne;
    INounsDescriptor descriptor;
    INounsArt art;

    string constant PAYOUT_NAME = "gami.eth";
    bytes payout = Preloader.dnsEncode(PAYOUT_NAME);
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    // A combination made of the newest traits. Checked in setUp to be unminted.
    uint256 freeToken;

    function setUp() public {
        vm.createSelectFork(vm.envString("ETH_RPC_URL"), vm.envUint("FORK_BLOCK"));
        descriptor = NOUNS.descriptor();
        art = descriptor.art();

        tndne = new ThisNounDoesNotExist(NOUNS, payout, Preloader.build(NOUNS));
        while (!tndne.synced()) tndne.sync(500);

        freeToken = tndne.tokenIdOf(
            0, descriptor.bodyCount() - 1, descriptor.accessoryCount() - 1, descriptor.headCount() - 1, 0
        );
        (bool exists,) = tndne.nounWithTraits(freeToken);
        assertFalse(exists, "pick another free combination");

        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
    }

    function _tokenOfNoun(uint256 nounId) internal view returns (uint256) {
        (uint48 a, uint48 b, uint48 c, uint48 d, uint48 e) = NOUNS.seeds(nounId);
        return tndne.tokenIdOf(a, b, c, d, e);
    }

    function _seedOf(uint256 tokenId) internal view returns (INounsDescriptor.Seed memory) {
        (uint256 a, uint256 b, uint256 c, uint256 d, uint256 e) = tndne.traitsOf(tokenId);
        return INounsDescriptor.Seed(uint48(a), uint48(b), uint48(c), uint48(d), uint48(e));
    }

    // ---------------------------------------------------------------- token ID

    function test_TokenIdIsTheTraitsInDecimal() public view {
        assertEq(tndne.tokenIdOf(1, 20, 95, 88, 14), 1020095088014);
        (uint256 a, uint256 b, uint256 c, uint256 d, uint256 e) = tndne.traitsOf(1020095088014);
        assertEq(a, 1);
        assertEq(b, 20);
        assertEq(c, 95);
        assertEq(d, 88);
        assertEq(e, 14);
        // Noun 1 really has those traits
        assertEq(_tokenOfNoun(1), 1020095088014);
    }

    function testFuzz_TokenIdRoundTrip(uint256 a, uint256 b, uint256 c, uint256 d, uint256 e) public view {
        a = bound(a, 0, 999);
        b = bound(b, 0, 999);
        c = bound(c, 0, 999);
        d = bound(d, 0, 999);
        e = bound(e, 0, 999);
        (uint256 a2, uint256 b2, uint256 c2, uint256 d2, uint256 e2) = tndne.traitsOf(tndne.tokenIdOf(a, b, c, d, e));
        assertTrue(a == a2 && b == b2 && c == c2 && d == d2 && e == e2);
    }

    function test_TokenIdBounds() public {
        vm.expectRevert(ThisNounDoesNotExist.InvalidTraits.selector);
        tndne.tokenIdOf(0, 0, 1000, 0, 0);
        vm.expectRevert(ThisNounDoesNotExist.InvalidTokenId.selector);
        tndne.traitsOf(1e15);
    }

    // ---------------------------------------------------------------- registry

    function test_RegistryKnowsEveryNoun() public view {
        uint256 next = tndne.nextNounId();
        assertGt(next, 2000);
        // The newest Noun exists, and nothing has been minted after it
        NOUNS.ownerOf(next - 1);
        assertTrue(tndne.synced());

        (bool exists, uint256 nounId) = tndne.nounWithTraits(_tokenOfNoun(1));
        assertTrue(exists);
        assertEq(nounId, 1);

        // Nouns 362 and 2003 share their traits: the registry keeps the first
        assertEq(_tokenOfNoun(362), _tokenOfNoun(2003));
        (, nounId) = tndne.nounWithTraits(_tokenOfNoun(2003));
        assertEq(nounId, 362);
    }

    function test_BurnedNounsCount() public {
        // Noun 1890 was burned: no owner, but its seed is still stored
        vm.expectRevert();
        NOUNS.ownerOf(1890);
        uint256 token = _tokenOfNoun(1890);
        (bool exists, uint256 nounId) = tndne.nounWithTraits(token);
        assertTrue(exists);
        assertEq(nounId, 1890);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ThisNounDoesNotExist.NounExists.selector, 1890));
        tndne.claim(token);
    }

    function test_RegistryGetsPastABurnedNounWithAZeroSeed() public {
        // Wipe the stored seed of burned Noun 1890, as if its seed had been all zeros
        vm.record();
        NOUNS.seeds(1890);
        (bytes32[] memory reads,) = vm.accesses(address(NOUNS));
        vm.store(address(NOUNS), reads[reads.length - 1], bytes32(0));
        (uint48 a, uint48 b, uint48 c, uint48 d, uint48 e) = NOUNS.seeds(1890);
        assertEq(uint256(a) + b + c + d + e, 0);

        ThisNounDoesNotExist fresh = new ThisNounDoesNotExist(NOUNS, payout, new ThisNounDoesNotExist.Preload[](0));
        while (!fresh.synced()) fresh.sync(500);
        assertEq(fresh.nextNounId(), tndne.nextNounId());
    }

    function test_ClaimNeedsTheRegistryToBeCurrent() public {
        ThisNounDoesNotExist fresh = new ThisNounDoesNotExist(NOUNS, payout, new ThisNounDoesNotExist.Preload[](0));
        vm.prank(alice);
        vm.expectRevert(ThisNounDoesNotExist.RegistryBehind.selector);
        fresh.claim(freeToken);
    }

    // ---------------------------------------------------------------- claim

    function test_ClaimRules() public {
        // A real Noun cannot be claimed
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ThisNounDoesNotExist.NounExists.selector, 1));
        tndne.claim(1020095088014);

        // A trait that does not exist cannot be claimed
        uint256 badHead = tndne.tokenIdOf(0, 0, 0, descriptor.headCount(), 0);
        vm.prank(alice);
        vm.expectRevert(ThisNounDoesNotExist.InvalidTraits.selector);
        tndne.claim(badHead);

        vm.prank(alice);
        tndne.claim(freeToken);
        assertEq(tndne.ownerOf(freeToken), alice);
        assertEq(tndne.totalSupply(), 1);
        assertEq(tndne.balanceOf(alice), 1);

        // Each combination once
        vm.prank(bob);
        vm.expectRevert(ThisNounDoesNotExist.AlreadyClaimed.selector);
        tndne.claim(freeToken);
    }

    function test_FirstClaimIsFreeThenThePriceDoubles() public {
        uint256 t0 = freeToken;
        uint256 t1 = freeToken + 1; // glasses 1
        uint256 t2 = freeToken + 2;
        uint256 t3 = freeToken + 3;

        assertEq(tndne.priceOf(alice), 0);
        vm.startPrank(alice);
        tndne.claim(t0);

        assertEq(tndne.priceOf(alice), 0.001 ether);
        vm.expectRevert(abi.encodeWithSelector(ThisNounDoesNotExist.Underpaid.selector, 0.001 ether));
        tndne.claim(t1);
        tndne.claim{value: 0.001 ether}(t1);

        assertEq(tndne.priceOf(alice), 0.002 ether);
        vm.expectRevert(abi.encodeWithSelector(ThisNounDoesNotExist.Underpaid.selector, 0.002 ether));
        tndne.claim{value: 0.001 ether}(t2);
        // Paying more than the price is a tip
        tndne.claim{value: 0.01 ether}(t2);

        assertEq(tndne.priceOf(alice), 0.004 ether);
        vm.stopPrank();

        // Another wallet starts from free, and can tip on a free claim
        assertEq(tndne.priceOf(bob), 0);
        vm.prank(bob);
        tndne.claim{value: 0.005 ether}(t3);

        assertEq(address(tndne).balance, 0.016 ether);
    }

    // ---------------------------------------------------------------- payout

    function test_PayoutNameEncodingAndNamehash() public {
        assertEq(payout, hex"0467616d690365746800");
        assertEq(tndne.payoutName(), payout);
        assertEq(tndne.PAYOUT_NODE(), 0x96492fea6cbe8080e85892598c0860e7fb17411d4a986ad7fb593fbb0f7e3d5e);

        // Published ENS namehash vectors
        ThisNounDoesNotExist.Preload[] memory none = new ThisNounDoesNotExist.Preload[](0);
        assertEq(
            new ThisNounDoesNotExist(NOUNS, Preloader.dnsEncode("eth"), none).PAYOUT_NODE(),
            0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae
        );
        assertEq(
            new ThisNounDoesNotExist(NOUNS, Preloader.dnsEncode("foo.eth"), none).PAYOUT_NODE(),
            0xde9b09fd7c5f901e23a3f19fecc54828e9c848539801e86591bd9801b019f84f
        );

        // Malformed encodings are refused
        vm.expectRevert(ThisNounDoesNotExist.BadPayoutName.selector);
        new ThisNounDoesNotExist(NOUNS, hex"", none);
        vm.expectRevert(ThisNounDoesNotExist.BadPayoutName.selector);
        new ThisNounDoesNotExist(NOUNS, hex"00", none);
        vm.expectRevert(ThisNounDoesNotExist.BadPayoutName.selector);
        new ThisNounDoesNotExist(NOUNS, hex"0467616d6903657468", none); // no terminator
        vm.expectRevert(ThisNounDoesNotExist.BadPayoutName.selector);
        new ThisNounDoesNotExist(NOUNS, hex"0967616d690365746800", none); // label runs past the end
    }

    function test_PayoutFollowsTheEnsName() public {
        // gami.eth lives in ENSv2. The old ENSv1 registry shows no resolver for it, the Universal Resolver does.
        address current = tndne.payout();
        assertEq(current, 0x387a161C6b25aA854100aBaED39274e51aaffffd);

        vm.prank(alice);
        tndne.claim{value: 1 ether}(freeToken);
        uint256 before = current.balance;
        tndne.withdraw(); // anyone can call
        assertEq(current.balance - before, 1 ether);
        assertEq(address(tndne).balance, 0);

        // The name is pointed somewhere else: the next withdrawal goes there
        address moved = makeAddr("moved");
        bytes memory lookup = abi.encodeWithSignature(
            "resolve(bytes,bytes)", payout, abi.encodeWithSignature("addr(bytes32)", tndne.PAYOUT_NODE())
        );
        vm.mockCall(address(tndne.ENS()), lookup, abi.encode(abi.encode(moved), address(1)));
        assertEq(tndne.payout(), moved);
        vm.prank(bob);
        tndne.claim{value: 2 ether}(freeToken + 1);
        tndne.withdraw();
        assertEq(moved.balance, 2 ether);

        // The name stops resolving: nothing moves, and the money waits
        vm.mockCallRevert(address(tndne.ENS()), lookup, "ResolverNotFound");
        assertEq(tndne.payout(), address(0));
        vm.prank(bob);
        tndne.claim{value: 3 ether}(freeToken + 2);
        vm.expectRevert(ThisNounDoesNotExist.PayoutUnset.selector);
        tndne.withdraw();
        assertEq(address(tndne).balance, 3 ether);

        // Until it resolves again
        vm.mockCall(address(tndne.ENS()), lookup, abi.encode(abi.encode(moved), address(1)));
        tndne.withdraw();
        assertEq(moved.balance, 5 ether);
    }

    function test_PayoutNameThatDoesNotResolve() public {
        ThisNounDoesNotExist t = new ThisNounDoesNotExist(
            NOUNS, Preloader.dnsEncode("this-name-is-not-registered-tndne.eth"), new ThisNounDoesNotExist.Preload[](0)
        );
        assertEq(t.payout(), address(0));
        vm.expectRevert(ThisNounDoesNotExist.PayoutUnset.selector);
        t.withdraw();
    }

    function test_ResolvesAnEnsV1NameToo() public {
        ThisNounDoesNotExist t =
            new ThisNounDoesNotExist(NOUNS, Preloader.dnsEncode("vitalik.eth"), new ThisNounDoesNotExist.Preload[](0));
        assertEq(t.payout(), 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045);
    }

    // ---------------------------------------------------------------- rendering

    function _assertSameAsNouns(ThisNounDoesNotExist t, uint256 tokenId) internal view {
        assertEq(
            Base64.encode(bytes(t.svg(tokenId))),
            descriptor.generateSVGImage(_seedOf(tokenId)),
            "SVG differs from the Nouns descriptor"
        );
    }

    function test_SvgIsExactlyWhatNounsDraws() public view {
        _assertSameAsNouns(tndne, 1020095088014); // Noun 1
        _assertSameAsNouns(tndne, _tokenOfNoun(2003));
        _assertSameAsNouns(tndne, freeToken);
        _assertSameAsNouns(tndne, tndne.tokenIdOf(1, 0, 0, 0, 0));
        _assertSameAsNouns(tndne, tndne.tokenIdOf(0, 17, 141, 252, 22)); // last images of the big pages
        _assertSameAsNouns(tndne, tndne.tokenIdOf(1, 30, 142, 253, 23)); // first images of the pages after
    }

    function test_EveryCachedPageIsTheInflatedNounsPage() public view {
        INounsArt.NounArtStoragePage[] memory pages = Preloader.pages(NOUNS);
        assertGt(pages.length, 4);
        uint256 bytesCached;
        for (uint256 i; i < pages.length; ++i) {
            assertTrue(tndne.isCached(pages[i].pointer));
            bytes memory cached = tndne.cachedPage(pages[i].pointer);
            assertEq(keccak256(cached), keccak256(Preloader.inflate(NOUNS, pages[i])));
            assertEq(cached.length, pages[i].decompressedLength);
            // Each image read through the descriptor equals the same image in the cached page
            bytes[] memory images = abi.decode(cached, (bytes[]));
            assertEq(images.length, pages[i].imageCount);
            bytesCached += cached.length;
        }
        console.log("pages cached", pages.length, "bytes", bytesCached);
    }

    function test_EveryTraitImageReadsBackExactly() public {
        // Every image of every trait, read through the cache, against the same image in the page
        // as the Nouns Inflator decompresses it. This walks every chunk boundary.
        INounsArt.NounArtStoragePage[][4] memory byTrait = [
            art.getBodiesTrait().storagePages,
            art.getAccessoriesTrait().storagePages,
            art.getHeadsTrait().storagePages,
            art.getGlassesTrait().storagePages
        ];
        uint256 checked;
        for (uint256 k; k < 4; ++k) {
            uint256 index;
            for (uint256 p; p < byTrait[k].length; ++p) {
                bytes[] memory images = abi.decode(Preloader.inflate(NOUNS, byTrait[k][p]), (bytes[]));
                for (uint256 i; i < images.length; ++i) {
                    assertEq(keccak256(tndne.traitImage(ThisNounDoesNotExist.Kind(k), index)), keccak256(images[i]));
                    ++index;
                    ++checked;
                }
            }
        }
        assertEq(
            checked,
            descriptor.bodyCount() + descriptor.accessoryCount() + descriptor.headCount() + descriptor.glassesCount()
        );
        console.log("trait images checked", checked);

        // And the same bytes the Nouns descriptor hands out, for one image per page of heads
        INounsArt.NounArtStoragePage[] memory heads = byTrait[2];
        uint256 first;
        for (uint256 p; p < heads.length; ++p) {
            assertEq(
                keccak256(tndne.traitImage(ThisNounDoesNotExist.Kind.Head, first)), keccak256(descriptor.heads(first))
            );
            first += heads[p].imageCount;
        }

        // An instance with nothing cached answers the same, through the descriptor
        ThisNounDoesNotExist fresh = new ThisNounDoesNotExist(NOUNS, payout, new ThisNounDoesNotExist.Preload[](0));
        assertEq(
            keccak256(fresh.traitImage(ThisNounDoesNotExist.Kind.Accessory, 77)),
            keccak256(tndne.traitImage(ThisNounDoesNotExist.Kind.Accessory, 77))
        );
    }

    function test_CachePageNeedsNoTrust() public {
        // No preloads: every page is decompressed onchain by the contract itself
        ThisNounDoesNotExist fresh = new ThisNounDoesNotExist(NOUNS, payout, new ThisNounDoesNotExist.Preload[](0));
        uint256 token = tndne.tokenIdOf(1, 30, 142, 253, 23);

        // Uncached, it draws through the Nouns descriptor
        _assertSameAsNouns(fresh, token);

        INounsArt.NounArtStoragePage[][4] memory byTrait = [
            art.getBodiesTrait().storagePages,
            art.getAccessoriesTrait().storagePages,
            art.getHeadsTrait().storagePages,
            art.getGlassesTrait().storagePages
        ];
        for (uint256 k; k < 4; ++k) {
            for (uint256 i; i < byTrait[k].length; ++i) {
                uint256 gasBefore = gasleft();
                fresh.cachePage(ThisNounDoesNotExist.Kind(k), i);
                uint256 used = gasBefore - gasleft();
                address pointer = byTrait[k][i].pointer;
                console.log("cachePage kind/page/gas", k, i, used);
                // Same bytes as the copy handed to the constructor of the other instance
                assertEq(keccak256(fresh.cachedPage(pointer)), keccak256(tndne.cachedPage(pointer)));
            }
        }
        vm.expectRevert(ThisNounDoesNotExist.AlreadyCached.selector);
        fresh.cachePage(ThisNounDoesNotExist.Kind.Head, 0);

        // Cached, it draws the same thing
        _assertSameAsNouns(fresh, token);
        _assertSameAsNouns(fresh, 1020095088014);
    }

    function test_TokenURI() public {
        vm.prank(alice);
        tndne.claim(freeToken);

        uint256 gasBefore = gasleft();
        string memory uri = tndne.tokenURI(freeToken);
        console.log("tokenURI gas with cache", gasBefore - gasleft());

        string memory prefix = "data:application/json;base64,";
        assertEq(_slice(uri, 0, bytes(prefix).length), prefix);
        string memory json = string(Base64.decode(_slice(uri, bytes(prefix).length, bytes(uri).length)));

        assertEq(vm.parseJsonString(json, ".name"), string.concat("This Noun Does Not Exist ", vm.toString(freeToken)));
        assertEq(vm.parseJsonString(json, ".description"), "A Noun that does not exist.");
        assertEq(vm.parseJsonUint(json, ".attributes[3].value"), descriptor.headCount() - 1);
        assertEq(vm.parseJsonString(json, ".attributes[5].trait_type"), "Improvenance");
        assertEq(vm.parseJsonString(json, ".attributes[5].value"), "None");
        assertEq(
            vm.parseJsonString(json, ".image"),
            string.concat("data:image/svg+xml;base64,", descriptor.generateSVGImage(_seedOf(freeToken)))
        );

        vm.expectRevert();
        tndne.tokenURI(freeToken + 1); // not claimed
    }

    function test_ContractURI() public {
        string memory uri = tndne.contractURI();
        assertEq(_slice(uri, 0, 29), "data:application/json;base64,");
        string memory json = string(Base64.decode(_slice(uri, 29, bytes(uri).length)));
        assertEq(vm.parseJsonString(json, ".name"), "This Noun Does Not Exist");
        assertEq(vm.parseJsonString(json, ".description"), "Nouns that do not exist. Fully onchain. CC0.");
        string memory picture = vm.parseJsonString(json, ".image");
        string memory svgText = string(Base64.decode(_slice(picture, 26, bytes(picture).length)));
        assertEq(_slice(svgText, 0, 4), "<svg");
        assertTrue(_endsWith(svgText, "</svg>"));
        vm.writeFile("out/collection.svg", svgText);
        vm.writeFile("out/collection.json", json);
    }

    function test_IsClaimable() public {
        assertTrue(tndne.isClaimable(freeToken));
        assertFalse(tndne.isClaimable(1020095088014)); // Noun 1
        assertFalse(tndne.isClaimable(_tokenOfNoun(1890))); // burned
        assertFalse(tndne.isClaimable(tndne.tokenIdOf(0, 0, 0, descriptor.headCount(), 0))); // no such head
        assertFalse(tndne.isClaimable(1e15)); // not a token ID
        assertFalse(tndne.isClaimable(type(uint256).max));

        vm.prank(alice);
        tndne.claim(freeToken);
        assertFalse(tndne.isClaimable(freeToken));

        // A Noun minted a moment ago counts before anyone registers it
        vm.prank(NOUNS.minter());
        uint256 minted = NOUNS.mint();
        assertFalse(tndne.isClaimable(_tokenOfNoun(minted)));
    }

    function test_TokenURIWithoutCacheCostsFarMore() public {
        ThisNounDoesNotExist fresh = new ThisNounDoesNotExist(NOUNS, payout, new ThisNounDoesNotExist.Preload[](0));
        while (!fresh.synced()) fresh.sync(500);
        uint256 token = tndne.tokenIdOf(0, 0, 0, 0, 0);
        (bool exists,) = fresh.nounWithTraits(token);
        if (exists) token = tndne.tokenIdOf(0, 0, 0, 0, 1);
        vm.prank(alice);
        fresh.claim(token);
        vm.prank(bob);
        tndne.claim(token);

        uint256 g = gasleft();
        fresh.tokenURI(token);
        uint256 uncached = g - gasleft();
        g = gasleft();
        tndne.tokenURI(token);
        uint256 cached = g - gasleft();
        console.log("tokenURI gas uncached / cached", uncached, cached);
        assertGt(uncached, cached * 5);
    }

    // ---------------------------------------------------------------- improvenance pixel

    function test_ImprovenancePixel() public {
        // The traits the next Noun will get if it is minted in this block
        uint256 nextId = tndne.nextNounId();
        INounsDescriptor.Seed memory seed = NOUNS.seeder().generateSeed(nextId, descriptor);
        uint256 token = tndne.tokenIdOf(seed.background, seed.body, seed.accessory, seed.head, seed.glasses);
        (bool exists,) = tndne.nounWithTraits(token);
        if (exists) vm.skip(true);

        vm.prank(alice);
        tndne.claim(token);

        string memory pixel = '<rect width="10" height="10" x="310" y="310" fill="#ff0000" /></svg>';
        string memory before = tndne.svg(token);
        assertFalse(_endsWith(before, pixel));
        _assertSameAsNouns(tndne, token);

        // The real Noun is born with the same traits
        vm.prank(NOUNS.minter());
        uint256 minted = NOUNS.mint();
        assertEq(minted, nextId);
        assertEq(_tokenOfNoun(nextId), token);

        // The pixel shows at once, before anyone registers the new Noun
        (bool matched, uint256 nounId) = tndne.nounWithTraits(token);
        assertTrue(matched);
        assertEq(nounId, nextId);
        string memory afterMint = tndne.svg(token);
        assertTrue(_endsWith(afterMint, pixel));
        // Apart from the pixel, nothing changed
        assertEq(
            _slice(afterMint, 0, bytes(afterMint).length - bytes(pixel).length),
            _slice(before, 0, bytes(before).length - 6)
        );

        string memory uri = tndne.tokenURI(token);
        string memory json = string(Base64.decode(_slice(uri, 29, bytes(uri).length)));
        assertEq(vm.parseJsonString(json, ".attributes[5].value"), string.concat("Noun ", vm.toString(nextId)));

        // Registering the Noun tells marketplaces to refresh the token (ERC-4906)
        assertTrue(tndne.supportsInterface(0x49064906));
        assertTrue(tndne.supportsInterface(0x80ac58cd));
        vm.expectEmit(address(tndne));
        emit ThisNounDoesNotExist.MetadataUpdate(token);
        // Still there once the Noun is registered, and after the Noun is burned
        assertEq(tndne.sync(10), 1);
        assertTrue(_endsWith(tndne.svg(token), pixel));
        vm.prank(NOUNS.minter());
        NOUNS.burn(nextId);
        assertTrue(_endsWith(tndne.svg(token), pixel));

        // An unclaimed combination never shows a pixel, even if a Noun has it
        assertFalse(_endsWith(tndne.svg(1020095088014), pixel));

        // The traits now belong to a Noun: nobody else can claim them
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ThisNounDoesNotExist.NounExists.selector, nextId));
        tndne.claim(token);
    }

    function test_ClaimRegistersNewNounsFirst() public {
        vm.prank(NOUNS.minter());
        uint256 minted = NOUNS.mint();
        uint256 token = _tokenOfNoun(minted);
        assertFalse(tndne.synced());

        // Claiming the brand new Noun's traits fails even though nobody called sync
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ThisNounDoesNotExist.NounExists.selector, minted));
        tndne.claim(token);

        // A different claim brings the registry up to date as a side effect
        if (token == freeToken) return;
        vm.prank(alice);
        tndne.claim(freeToken);
        assertTrue(tndne.synced());
        assertEq(tndne.nextNounId(), minted + 1);
    }

    // ---------------------------------------------------------------- the future

    function test_NewTraitAddedByNounsDao() public {
        IDescriptorAdmin admin = IDescriptorAdmin(address(descriptor));
        uint256 newHead = admin.headCount();
        uint256 token = tndne.tokenIdOf(0, 0, 0, newHead, 0);

        vm.prank(alice);
        vm.expectRevert(ThisNounDoesNotExist.InvalidTraits.selector);
        tndne.claim(token);

        // The DAO adds a head, reusing the compressed bytes of the newest one
        INounsArt.NounArtStoragePage[] memory pages = art.getHeadsTrait().storagePages;
        INounsArt.NounArtStoragePage memory last = pages[pages.length - 1];
        bytes memory code = last.pointer.code;
        bytes memory compressed = new bytes(code.length - 1);
        for (uint256 i; i < compressed.length; ++i) {
            compressed[i] = code[i + 1];
        }
        vm.prank(admin.owner());
        admin.addHeads(compressed, last.decompressedLength, last.imageCount);
        assertEq(admin.headCount(), newHead + 1);

        // Claimable and drawn straight away, with no change to this contract
        vm.prank(alice);
        tndne.claim(token);
        _assertSameAsNouns(tndne, token);

        // Anyone can then cache the new page
        tndne.cachePage(ThisNounDoesNotExist.Kind.Head, pages.length);
        _assertSameAsNouns(tndne, token);
    }

    function test_FallsBackIfAFutureDescriptorDropsArt() public {
        vm.prank(alice);
        tndne.claim(freeToken);

        // A descriptor without art(): the token still has metadata, drawn by the descriptor itself
        vm.mockCallRevert(address(descriptor), abi.encodeWithSelector(INounsDescriptor.art.selector), "gone");
        string memory uri = tndne.tokenURI(freeToken);
        assertEq(_slice(uri, 0, 29), "data:application/json;base64,");
        string memory json = string(Base64.decode(_slice(uri, 29, bytes(uri).length)));
        assertEq(vm.parseJsonString(json, ".name"), string.concat("This Noun Does Not Exist ", vm.toString(freeToken)));
        assertEq(
            vm.parseJsonString(json, ".image"),
            string.concat("data:image/svg+xml;base64,", descriptor.generateSVGImage(_seedOf(freeToken)))
        );
    }

    // ---------------------------------------------------------------- helpers

    function _slice(string memory s, uint256 from, uint256 to) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        bytes memory out = new bytes(to - from);
        for (uint256 i = from; i < to; ++i) {
            out[i - from] = b[i];
        }
        return string(out);
    }

    function _endsWith(string memory s, string memory suffix) internal pure returns (bool) {
        bytes memory a = bytes(s);
        bytes memory b = bytes(suffix);
        if (a.length < b.length) return false;
        for (uint256 i; i < b.length; ++i) {
            if (a[a.length - b.length + i] != b[i]) return false;
        }
        return true;
    }
}
