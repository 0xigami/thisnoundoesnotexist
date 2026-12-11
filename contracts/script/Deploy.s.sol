// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {INounsToken} from "../src/INouns.sol";
import {ThisNounDoesNotExist} from "../src/ThisNounDoesNotExist.sol";
import {Preloader} from "./Preloader.sol";

/// @notice Deploys This Noun Does Not Exist on mainnet.
///   forge script script/Deploy.s.sol --rpc-url mainnet --broadcast
/// Payments go to gami.eth unless PAYOUT_ENS names another ENS name.
/// Steps: decompress every Nouns art page locally and deploy the copies, deploy the token,
/// then register every Noun minted so far.
contract Deploy is Script {
    INounsToken constant NOUNS = INounsToken(0x9C8fF314C9Bc7F6e59A9d9225Fb22946427eDC03);
    uint256 constant SYNC_BATCH = 300;

    function run() external returns (ThisNounDoesNotExist tndne) {
        // Lowercase ASCII name that resolves onchain. Offchain (CCIP) names cannot be read by a contract.
        string memory payoutName = vm.envOr("PAYOUT_ENS", string("gami.eth"));

        vm.startBroadcast();
        ThisNounDoesNotExist.Preload[] memory preloads = Preloader.build(NOUNS);
        tndne = new ThisNounDoesNotExist(NOUNS, Preloader.dnsEncode(payoutName), preloads);
        while (!tndne.synced()) tndne.sync(SYNC_BATCH);
        vm.stopBroadcast();

        console.log("TNDNE", address(tndne));
        address payout = tndne.payout();
        require(payout != address(0), "payout name does not resolve onchain");
        console.log("payout name", payoutName);
        console.log("payout address today", payout);
        console.log("pages cached", preloads.length);
        console.log("Nouns registered", tndne.nextNounId());
    }
}
