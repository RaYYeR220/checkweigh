// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixture} from "./Fixture.sol";
import {Aevum} from "./Aevum.sol";
import {AuthCaptureEscrow} from "../../src/vendor/commerce-payments/AuthCaptureEscrow.sol";
import {ReputationRegistry} from "../../src/vendor/erc8004/ReputationRegistry.sol";
import {GoodsReceipt} from "../../src/receipts/GoodsReceipt.sol";
import {CheckweighPolicy} from "../../src/x402/CheckweighPolicy.sol";
import {CheckweighOperator} from "../../src/x402/CheckweighOperator.sol";
import {MandatePolicy} from "../../src/kernel/MandatePolicy.sol";
import {OpenMandate, Checkout} from "../../src/mandates/MandateTypes.sol";

/// @notice The full Checkweigh stack on an Aevum fork, with the café's Kernel account and agent session key.
abstract contract StackFixture is Fixture {
    GoodsReceipt internal receipts;
    CheckweighPolicy internal policy;
    CheckweighOperator internal operator;
    ReputationRegistry internal reputation;
    MandatePolicy internal sessionPolicy;

    bytes4 internal constant PID = 0x0000ca1e;
    uint256 internal constant OWNER_KEY = 0x0A11CE;
    bytes32 internal mandateId;

    function _deployStack() internal {
        _forkAndDeployCore();
        receipts = new GoodsReceipt(registry, identity);
        policy = new CheckweighPolicy(registry, receipts, escrow);
        reputation = new ReputationRegistry(Aevum.AGENT_IDENTITY);
        operator = new CheckweighOperator(escrow, registry, receipts, policy, reputation);
        registry.wire(address(operator), address(policy), feeReceiver);
        policy.wire(address(operator));
        sessionPolicy = new MandatePolicy(registry, Aevum.TUSD8);
    }

    function _setUpCafe(OpenMandate memory m) internal {
        account = _createAccount(_rootId(Aevum.ECDSA_VALIDATOR), abi.encodePacked(vm.addr(OWNER_KEY)), bytes32(uint256(7)));
        m.account = account;
        vm.prank(account);
        mandateId = registry.register(m);
        _installPermission(account, PID, address(sessionPolicy), abi.encodePacked(mandateId), agent);
        _fund(account, 20_000_000);
    }

    /// @dev present + authorize, the way the facilitator does it.
    function _hold(Checkout memory co, uint256 merchantKey) internal returns (Presented memory p, bytes32 pih) {
        p = _prepare(mandateId, co, merchantKey);
        (, pih) = _present(p);
        bytes memory fundingSig = _permissionSig(PID, agentKey, account, registry.digestFor(p.pi));
        operator.authorize(
            p.pi, p.pi.maxAmount, address(collector), fundingSig, p.pi.receiver, address(policy), uint256(p.pmHash)
        );
    }

    function _receiptSig(uint256 key, bytes32 pih, uint32[] memory qty, uint16 seq) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            key,
            receipts.hashTypedData(
                keccak256(abi.encode(receipts.RECEIPT_TYPEHASH(), pih, keccak256(abi.encodePacked(qty)), seq))
            )
        );
        return abi.encodePacked(r, s, v);
    }

    function _receipt(bytes32 pih, uint32[] memory qty, uint16 seq) internal {
        bytes memory sig = _receiptSig(agentKey, pih, qty, seq);
        receipts.record(pih, qty, seq, sig);
    }

    function _qty(uint32 a) internal pure returns (uint32[] memory q) {
        q = new uint32[](1);
        q[0] = a;
    }

    function _disputeSig(bytes32 pih, bytes32 reason) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            agentKey, receipts.hashTypedData(keccak256(abi.encode(receipts.DISPUTE_TYPEHASH(), pih, reason)))
        );
        return abi.encodePacked(r, s, v);
    }

    function _dispute(bytes32 pih, bytes32 reason) internal {
        bytes memory sig = _disputeSig(pih, reason);
        receipts.dispute(pih, reason, sig);
    }

    function _merchantSig(uint256 key, bytes32 structHash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, operator.hashTypedData(structHash));
        return abi.encodePacked(r, s, v);
    }

    function _held(bytes32 pih) internal view returns (uint120 capturable, uint120 refundable) {
        (, capturable, refundable) = escrow.paymentState(pih);
    }

    function _fillRate(uint256 merchantId) internal view returns (uint64 count, int128 value) {
        address[] memory clients = new address[](1);
        clients[0] = address(operator);
        (count, value,) = reputation.getSummary(merchantId, clients, "fill-rate", "checkweigh");
    }
}
