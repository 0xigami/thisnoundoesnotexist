// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// The parts of the Nouns and ENS contracts that This Noun Does Not Exist reads.

interface INounsToken {
    function seeds(uint256 nounId)
        external
        view
        returns (uint48 background, uint48 body, uint48 accessory, uint48 head, uint48 glasses);

    function ownerOf(uint256 nounId) external view returns (address);

    function descriptor() external view returns (INounsDescriptor);
}

interface INounsDescriptor {
    struct Seed {
        uint48 background;
        uint48 body;
        uint48 accessory;
        uint48 head;
        uint48 glasses;
    }

    // Every descriptor the Nouns token can use has these (INounsDescriptorMinimal)
    function backgroundCount() external view returns (uint256);
    function bodyCount() external view returns (uint256);
    function accessoryCount() external view returns (uint256);
    function headCount() external view returns (uint256);
    function glassesCount() external view returns (uint256);
    function genericDataURI(string calldata name, string calldata description, Seed memory seed)
        external
        view
        returns (string memory);

    // Descriptor V2 and V3
    function art() external view returns (INounsArt);
    function renderer() external view returns (ISVGRenderer);
    function backgrounds(uint256 index) external view returns (string memory);
    function bodies(uint256 index) external view returns (bytes memory);
    function accessories(uint256 index) external view returns (bytes memory);
    function heads(uint256 index) external view returns (bytes memory);
    function glasses(uint256 index) external view returns (bytes memory);
    function generateSVGImage(Seed memory seed) external view returns (string memory);
}

interface INounsArt {
    struct NounArtStoragePage {
        uint16 imageCount;
        uint80 decompressedLength;
        address pointer;
    }

    struct Trait {
        NounArtStoragePage[] storagePages;
        uint256 storedImagesCount;
    }

    function inflator() external view returns (IInflator);
    function palettes(uint8 paletteIndex) external view returns (bytes memory);
    function getBodiesTrait() external view returns (Trait memory);
    function getAccessoriesTrait() external view returns (Trait memory);
    function getHeadsTrait() external view returns (Trait memory);
    function getGlassesTrait() external view returns (Trait memory);
}

interface IInflator {
    /// @return errorCode Zero on success.
    function puff(bytes memory source, uint256 destlen) external pure returns (uint8 errorCode, bytes memory);
}

interface ISVGRenderer {
    struct Part {
        bytes image;
        bytes palette;
    }

    function generateSVGParts(Part[] memory parts) external pure returns (string memory);
}

interface IUniversalResolver {
    /// @param name The ENS name, DNS-encoded.
    /// @param data The resolver call to make for it, such as addr(node).
    function resolve(bytes calldata name, bytes calldata data)
        external
        view
        returns (bytes memory result, address resolver);
}

interface IENSResolver {
    function addr(bytes32 node) external view returns (address payable);
}
