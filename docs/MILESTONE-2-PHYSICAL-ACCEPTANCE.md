# Milestone 2 physical-device acceptance checklist

Use fictional orders on a private HTTPS preview. Keep an administrator, two retailers, a driver and a warehouse user available. Complete one copy of this checklist per device and printer combination.

| Test record | Value |
| --- | --- |
| Date and tester | |
| Delivery OS commit | |
| iPhone model and iOS/Safari version | |
| Android model and Chrome version, if applicable | |
| Thermal printer model, driver and DPI | |
| Test order, route and package references | |
| Results, defects and screenshots | |

## Prepare the pilot

- [ ] Start the preview on the computer's private Wi-Fi address with a certificate trusted by the phone. Open the HTTPS URL in Safari and confirm the sign-in screen loads. [Private HTTPS setup](MILESTONE-2.md#test-on-a-physical-iphone)
- [ ] Create a fictional three-piece warehouse delivery and a one-piece direct delivery. Assign them to a route. Save the order and package references for comparison.
- [ ] Sign in as the warehouse user. Receive the warehouse pieces and store one of them. Verify that moving it to a second location records both ends of the movement.

## iPhone camera and driver app

- [ ] Open **Scan → Open camera** in Safari. Grant camera permission. The rear camera shows a live preview with visible framing.
- [ ] Scan each printed package label under good light. The matched package reference and action are visible before confirmation. Closing the scan view releases the camera.
- [ ] Deny camera permission once, then use manual entry to verify the same package. Restore permission and verify the camera opens again.
- [ ] Scan a label assigned to another route and confirm the app blocks it. Confirm a valid scan twice and verify that one movement is recorded.
- [ ] Attempt to start the route with a piece missing. Verify that departure is blocked and that the missing count is visible. Load the remaining pieces and start the route.
- [ ] Leave the scanner open, disconnect Wi-Fi and cellular, and queue a scan. Reconnect and confirm the queued count clears without a duplicate movement. A queued scan only counts as verified after the server acknowledges it.
- [ ] Confirm that route progress and remaining stops update after a completed stop. Test a failed or partial outcome on a separate fictional stop.
- [ ] Repeat the supported scan flow on Android Chrome if it is part of the pilot.

## Native photo capture and touch signature

- [ ] Open **My routes → Stop actions**. Use the phone camera to capture an image of a fictional delivery. Verify the preview before submission.
- [ ] Use a finger to sign. Confirm that drawing stays within the signature box and that clearing and redrawing work. Enter a fictional signer name.
- [ ] Confirm the delivery after all pieces are verified. Reload the order as the owning retailer. Verify that the photo and signature load and that the outcome and history match the driver view.
- [ ] Sign in as the second retailer. The order and proof requests should return an unavailable result. Open the customer tracking link separately and confirm only public shipment details are shown.

## 4×6 thermal labels

- [ ] Open **Print 4×6 labels** and select 4×6 stock in the printer driver. Use actual size or 100% scale. Print one complete label for each distinct package.
- [ ] Measure a printed label and check that the 4×6 layout fits. Confirm the QR quiet zone and text remain clear of the label edges.
- [ ] Scan every printed QR on the phone and match each result to its human-readable package ID. Check for ink or heat saturation, clipping, and skew.
- [ ] Change the delivery address on a separate eligible fictional order and reprint one existing label. The package ID and QR should resolve to the original package.
- [ ] Record printer model, driver settings, paper stock, and any repeatable failure. Mark physical acceptance complete only after each required item passes.
