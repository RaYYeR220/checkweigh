// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {KernelHelper} from "./utils/KernelHelper.sol";
import {Aevum} from "./utils/Aevum.sol";
import {CapVault} from "../src/baseline/CapVault.sol";

contract CapVaultTest is KernelHelper {
    CapVault vault;
    address owner = makeAddr("owner");
    address agentAddr = makeAddr("agent");
    address shop = makeAddr("shop");

    function setUp() public {
        vm.createSelectFork("aevum", Aevum.FORK_BLOCK);
        vault = new CapVault(owner, Aevum.TUSD8);
        _fund(address(vault), 10_000_000);
        vm.startPrank(owner);
        vault.setAgent(agentAddr, 3_000_000, 6_000_000, uint48(block.timestamp + 30 days));
        vault.allow(shop, true);
        vm.stopPrank();
    }

    function test_paysWithinCaps() public {
        vm.prank(agentAddr);
        vault.pay(shop, 2_000_000, "o1");
        assertEq(_tusd8Balance(shop), 2_000_000);
    }

    function test_capsAndAllowlistHold() public {
        vm.startPrank(agentAddr);
        vm.expectRevert(CapVault.OverPaymentCap.selector);
        vault.pay(shop, 3_000_001, "big");
        vm.expectRevert(CapVault.MerchantNotAllowed.selector);
        vault.pay(makeAddr("lookalike"), 1, "x");
        vault.pay(shop, 3_000_000, "a");
        vault.pay(shop, 3_000_000, "b");
        vm.expectRevert(CapVault.OverDailyCap.selector);
        vault.pay(shop, 1, "c");
        vm.stopPrank();
    }

    function test_killAndExpiry() public {
        vm.prank(owner);
        vault.kill();
        vm.prank(agentAddr);
        vm.expectRevert(CapVault.IsKilled.selector);
        vault.pay(shop, 1, "k");
        vm.prank(owner);
        vault.setAgent(agentAddr, 3_000_000, 6_000_000, uint48(block.timestamp + 1));
        vm.warp(block.timestamp + 2);
        vm.prank(agentAddr);
        vm.expectRevert(CapVault.Expired.selector);
        vault.pay(shop, 1, "e");
    }
}
