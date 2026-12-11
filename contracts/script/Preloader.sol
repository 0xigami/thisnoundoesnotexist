// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {INounsToken, INounsArt} from "../src/INouns.sol";
import {ThisNounDoesNotExist} from "../src/ThisNounDoesNotExist.sol";

/// @notice Builds the decompressed art pages handed to the constructor.
/// @dev Decompression runs the Nouns Inflator on the Nouns storage pages. For the largest pages that
///      costs more gas than one transaction may use, which is why it is done here, in a local
///      simulation, and only the results are deployed.
library Preloader {
    uint256 internal constant CHUNK = 24_000;

    /// @notice Every storage page of the current Nouns art: bodies, accessories, heads, glasses.
    function pages(INounsToken nouns) internal view returns (INounsArt.NounArtStoragePage[] memory all) {
        INounsArt art = nouns.descriptor().art();
        INounsArt.NounArtStoragePage[][4] memory byTrait = [
            art.getBodiesTrait().storagePages,
            art.getAccessoriesTrait().storagePages,
            art.getHeadsTrait().storagePages,
            art.getGlassesTrait().storagePages
        ];
        uint256 total;
        for (uint256 t; t < 4; ++t) {
            total += byTrait[t].length;
        }
        all = new INounsArt.NounArtStoragePage[](total);
        uint256 k;
        for (uint256 t; t < 4; ++t) {
            for (uint256 i; i < byTrait[t].length; ++i) {
                all[k++] = byTrait[t][i];
            }
        }
    }

    /// @notice A page as the Nouns Inflator decompresses it.
    function inflate(INounsToken nouns, INounsArt.NounArtStoragePage memory page)
        internal
        view
        returns (bytes memory data)
    {
        bytes memory code = page.pointer.code;
        bytes memory compressed = new bytes(code.length - 1);
        // SSTORE2: skip the STOP byte in front of the data
        for (uint256 i; i < compressed.length; ++i) {
            compressed[i] = code[i + 1];
        }
        uint8 err;
        (err, data) = nouns.descriptor().art().inflator().puff(compressed, page.decompressedLength);
        require(err == 0 && data.length == page.decompressedLength, "inflate failed");
    }

    /// @notice Deploy `data` as contracts of at most CHUNK bytes, each prefixed with a STOP byte.
    function store(bytes memory data) internal returns (address[] memory chunks) {
        chunks = new address[]((data.length + CHUNK - 1) / CHUNK);
        for (uint256 c; c < chunks.length; ++c) {
            uint256 start = c * CHUNK;
            uint256 size = data.length - start;
            if (size > CHUNK) size = CHUNK;
            bytes memory slice = new bytes(size);
            for (uint256 i; i < size; ++i) {
                slice[i] = data[start + i];
            }
            bytes memory init = abi.encodePacked(hex"61", uint16(size + 1), hex"80600a3d393df3", hex"00", slice);
            address pointer;
            assembly ("memory-safe") {
                pointer := create(0, add(init, 0x20), mload(init))
            }
            require(pointer != address(0), "chunk deploy failed");
            chunks[c] = pointer;
        }
    }

    /// @notice DNS encoding of a lowercase ASCII name: each label behind its length, then a zero byte.
    ///         "gami.eth" becomes 0x0467616d690365746800.
    function dnsEncode(string memory name) internal pure returns (bytes memory out) {
        bytes memory b = bytes(name);
        out = new bytes(b.length + 2);
        uint256 labelStart;
        for (uint256 i; i <= b.length; ++i) {
            if (i == b.length || b[i] == ".") {
                uint256 length = i - labelStart;
                require(length > 0 && length < 64, "bad label");
                out[labelStart] = bytes1(uint8(length));
                for (uint256 k; k < length; ++k) {
                    out[labelStart + 1 + k] = b[labelStart + k];
                }
                labelStart = i + 1;
            }
        }
    }

    /// @notice Decompress and deploy every current page.
    function build(INounsToken nouns) internal returns (ThisNounDoesNotExist.Preload[] memory preloads) {
        INounsArt.NounArtStoragePage[] memory all = pages(nouns);
        preloads = new ThisNounDoesNotExist.Preload[](all.length);
        for (uint256 i; i < all.length; ++i) {
            preloads[i] = ThisNounDoesNotExist.Preload({pointer: all[i].pointer, chunks: store(inflate(nouns, all[i]))});
        }
    }
}
