// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {AuthCaptureEscrow} from "../src/vendor/commerce-payments/AuthCaptureEscrow.sol";
import {ERC3009PaymentCollector} from "../src/vendor/commerce-payments/collectors/ERC3009PaymentCollector.sol";
import {ReputationRegistry} from "../src/vendor/erc8004/ReputationRegistry.sol";
import {MLDSA65Verifier} from "../src/pq/MLDSA65Verifier.sol";
import {HybridValidator} from "../src/kernel/HybridValidator.sol";
import {MandatePolicy} from "../src/kernel/MandatePolicy.sol";
import {MandateRegistry} from "../src/mandates/MandateRegistry.sol";
import {GoodsReceipt} from "../src/receipts/GoodsReceipt.sol";
import {CheckweighPolicy} from "../src/x402/CheckweighPolicy.sol";
import {CheckweighOperator} from "../src/x402/CheckweighOperator.sol";
import {IAgentIdentity} from "../src/identity/IAgentIdentity.sol";

/// @notice Deploys and wires the Checkweigh contracts on QDay Aevum testnet.
///   DEPLOYER_KEY=0x… FEE_RECEIVER=0x… forge script script/Deploy.s.sol --rpc-url aevum --broadcast --slow
contract Deploy is Script {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    address constant MULTICALL3 = 0xcA11bde05977b3631167028862bE2a173976CA11;
    address constant AGENT_IDENTITY = 0xF45E7f39Caba1d2055f613970575a7e7069636Be;
    address constant ENTRYPOINT_V07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    address constant KERNEL_FACTORY = 0xaac5D4240AF87249B3f71BC8E4A2cae074A3E419;
    address constant ECDSA_SIGNER = 0x6A6F069E2a08c2468e7724Ab3250CdBFBA14D4FF;

    function run() external {
        uint256 key = vm.envUint("DEPLOYER_KEY");
        address feeReceiver = vm.envAddress("FEE_RECEIVER");
        uint256 startBlock = block.number;

        vm.startBroadcast(key);
        MLDSA65Verifier verifier = new MLDSA65Verifier();
        HybridValidator hybrid = new HybridValidator(verifier);
        AuthCaptureEscrow escrow = new AuthCaptureEscrow();
        ERC3009PaymentCollector collector = new ERC3009PaymentCollector(address(escrow), MULTICALL3);
        MandateRegistry registry = new MandateRegistry(escrow, address(collector), TUSD8, IAgentIdentity(AGENT_IDENTITY));
        GoodsReceipt receipts = new GoodsReceipt(registry, IAgentIdentity(AGENT_IDENTITY));
        CheckweighPolicy policy = new CheckweighPolicy(registry, receipts, escrow);
        ReputationRegistry reputation = new ReputationRegistry(AGENT_IDENTITY);
        CheckweighOperator operator = new CheckweighOperator(escrow, registry, receipts, policy, reputation);
        MandatePolicy sessionPolicy = new MandatePolicy(registry, TUSD8);
        registry.wire(address(operator), address(policy), feeReceiver);
        policy.wire(address(operator));
        vm.stopBroadcast();

        string memory o = "deployment";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeUint(o, "startBlock", startBlock);
        vm.serializeAddress(o, "deployer", vm.addr(key));
        vm.serializeAddress(o, "feeReceiver", feeReceiver);
        vm.serializeAddress(o, "tUSD8", TUSD8);
        vm.serializeAddress(o, "agentIdentity", AGENT_IDENTITY);
        vm.serializeAddress(o, "entryPoint", ENTRYPOINT_V07);
        vm.serializeAddress(o, "kernelFactory", KERNEL_FACTORY);
        vm.serializeAddress(o, "ecdsaSigner", ECDSA_SIGNER);
        vm.serializeAddress(o, "multicall3", MULTICALL3);
        vm.serializeAddress(o, "mldsa65Verifier", address(verifier));
        vm.serializeAddress(o, "hybridValidator", address(hybrid));
        vm.serializeAddress(o, "authCaptureEscrow", address(escrow));
        vm.serializeAddress(o, "erc3009Collector", address(collector));
        vm.serializeAddress(o, "mandateRegistry", address(registry));
        vm.serializeAddress(o, "goodsReceipt", address(receipts));
        vm.serializeAddress(o, "checkweighPolicy", address(policy));
        vm.serializeAddress(o, "reputationRegistry", address(reputation));
        vm.serializeAddress(o, "checkweighOperator", address(operator));
        string memory json = vm.serializeAddress(o, "mandatePolicy", address(sessionPolicy));
        vm.writeJson(json, string.concat("../deployments/", vm.envOr("DEPLOYMENT_NAME", string("aevum-testnet")), ".json"));
    }
}
