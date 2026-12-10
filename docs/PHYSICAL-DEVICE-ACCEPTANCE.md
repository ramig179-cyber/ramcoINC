# Physical iPhone, Android and label acceptance

Use fictional records on a private network. Record the device, OS and browser version, build commit, printer, driver and results. The desktop browser suite simulates phone screens, GPS, a camera feed, a touch-drawing workflow and lost connectivity. Run the checks below on the actual pilot hardware.

## Open the private preview from an iPhone

1. Connect the iPhone and the Windows computer to the same private Wi-Fi. Use the computer's private LAN hostname or address. Obtain an HTTPS certificate whose subject alternative name matches that hostname or address and whose issuer is trusted by the phone. Use your existing internal certificate process or a private development CA you control. [Milestone 2 private HTTPS setup](MILESTONE-2.md#test-on-a-physical-iphone)
2. In a separate local test environment, set `HOST=0.0.0.0`, `APP_ORIGIN=https://<private-lan-host>:4173`, `TLS_CERT_FILE`, `TLS_KEY_FILE`, `DEMO_MODE=1` and a dedicated `DATA_DIR`. Keep the port reachable only from the private network and start one server per directory. Run `pnpm build`, then `pnpm start`. Avoid router port forwarding or public tunnels.
3. Open the HTTPS address in Safari. Certificate warnings mean the certificate or trust chain needs correction. From Safari, add the page to the Home Screen and open Delivery OS from its icon. On Android, open the same private HTTPS address in Chrome and check its install or Home Screen menu. [WebKit Home Screen web apps](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

## Test each device and printer

- [ ] Sign in as the fictional administrator and retailer. Confirm readable English and French labels, usable forms and navigation, and the standalone app icon.
- [ ] Create a three-piece order, print 4×6 labels at actual size, and physically measure the stock. Check quiet zones, readable reference numbers and clipping. Scan all labels from both phones. Confirm each code resolves to a unique existing package ID.
- [ ] Sign in as the assigned driver. Grant camera access, recover once from permission denial, and try bright, low-light and slightly skewed labels. Verify manual entry remains available and duplicate scans do not create multiple movements.
- [ ] Record a fictional photo from the rear phone camera and a finger signature. Check image orientation, the drawing area, clearing and redrawing, and retailer visibility of both proofs. Confirm the other retailer cannot retrieve them.
- [ ] Start the route, open stops once online, lose connectivity in the same browser tab and reload. Verify cached instructions. Queue a scan, exception and proof attempt. Reconnect and check that each item synchronizes once or reports a specific conflict. Repeat with a dropout during upload. Check that sign-out clears local customer data.
- [ ] Start foreground GPS on an active route. Check accuracy, timestamp, the correct customer ETA when eligible, permission denial and automatic stop on route completion. Lock the iPhone or switch apps and confirm that foreground sharing cannot be treated as continuous background tracking.
- [ ] Confirm customer tracking, date confirmation or requested reschedule from a private tracking link. Check that the tracking link reveals no other delivery, customer or truck coordinates.
- [ ] Repeat from the actual Wi-Fi and carrier conditions used by the pilot. Complete the [warehouse, handoff and thermal checklist](MILESTONE-2-PHYSICAL-ACCEPTANCE.md).
