# Delivery OS Milestone 2

## Checkpoint and recovery

The Git tag `checkpoint/milestone-1` identifies the reviewed Milestone 1 commit `596dc3e`. A stopped-server copy of the development database is in `.data/backups/demo-before-milestone-2-20261210-153404/`. The backup is ignored by Git. Every copied file was checked against its original SHA-256 checksum.

The Milestone 1 baseline passed lint, type checks, all four API tests, and its desktop/mobile browser test before code changes. A separate restored copy migrated successfully with 9 orders, 6 accounts, 23 packages, and matching package IDs, references, and QR codes. The migration adds custody, attempts, proof, exceptions, returns, tracking, and imports to the existing records. Published and draft routes gain the new stop confirmation workflow. Routes already underway keep their original scan completion behavior.

## Try operational management

1. As **Maison Nordique**, create a fictional delivery with two or three pieces and select **Via warehouse**. Open the 4 × 6 labels or keep the package IDs handy.
2. As **Warehouse**, open **Incoming**. Find the package by scanning its QR or entering its ID, then confirm **Receive**. Use **Put away** with a storage location and **Transfer** to move it. **History** shows the custody sequence. An administrator can create locations in the same workspace.
3. As **Administrator**, create and publish a route with the order and an available truck and driver. Choose a date without an existing assignment. As **Warehouse**, choose **Load truck**, select the published route, and confirm all the pieces. Try the wrong route to see the validation.
4. As **Driver**, open the route and check loaded pieces and remaining stops. Choose **Start route**. Use **Scan → Deliver** to verify each piece for the stop. Open **My routes → Stop actions** for Maps, contact buttons, or the delivery outcome. Capture up to three photos and sign on the canvas, or enter the reason proof is unavailable. Confirm the outcome.
5. As **Maison Nordique**, open the order and confirm that the history, proof, and status are visible. Use **Get tracking link** and open it in a private browser window. It contains the reference, scheduled date, delivery window, and public progress. Links expire after 30 days and can be revoked.
6. Request a return or exchange from the delivered order and select its pieces. Approve the request under **Returns** as **Administrator**. An approved exchange creates a separate outbound order with new package identifiers. As **Warehouse**, receive the returned piece against the original QR.
7. In **Import**, download the Excel template and enter fictional rows with unique retailer references. Upload the first worksheet of an `.xlsx` file or a CSV, validate and preview the results, then confirm. Invalid and duplicate rows are skipped. Imports accept up to 250 orders per file. Use ISO dates, such as `2026-12-11`.

For a direct delivery, choose **Direct to customer** and load through the driver scanner. For a missing package, confirm that **Start route** blocks departure. An administrator may authorize an exception with a reason on the dispatch screen. An active driver's stop form supports failed or partial outcomes with reason codes and sends extra charge proposals to **Exceptions** for review. The dispatch view shows package progress per stop, and **Exceptions** shows overdue stops, reported issues, charges, and administrative activity.

## Test on a physical iPhone

1. Connect the Windows computer and iPhone to the same private Wi-Fi network. Find the computer's Wi-Fi IPv4 address with `ipconfig`. Use that address in the examples below in place of `192.168.1.25`.
2. Use a certificate trusted by the iPhone that includes the computer's LAN IP. For a local test certificate, use [mkcert](https://github.com/FiloSottile/mkcert). Run the commands below in the project folder. Open the public `rootCA.pem` from the directory returned by `mkcert -CAROOT` on the test iPhone, install its downloaded profile, and enable it in **Settings → General → About → Certificate Trust Settings**. Keep the CA and server private keys on the computer. [Apple certificate trust instructions](https://support.apple.com/en-us/102390)

   ```powershell
   mkcert -install
   mkcert -cert-file .data/iphone-preview.pem -key-file .data/iphone-preview-key.pem 192.168.1.25
   mkcert -CAROOT
   ```

3. Stop the desktop instance before opening the same database from the phone preview. Copy `.env.example` to `.env` if needed and set these values, then run `pnpm start`. If Windows prompts for firewall access, use the private network only.

   ```dotenv
   HOST=192.168.1.25
   PORT=4173
   DEMO_MODE=1
   DATA_DIR=.data/demo
   APP_ORIGIN=https://192.168.1.25:4173
   TLS_CERT_FILE=.data/iphone-preview.pem
   TLS_KEY_FILE=.data/iphone-preview-key.pem
   ```

4. On the iPhone, open `https://192.168.1.25:4173` in Safari. Sign in as the demo **Driver** and select a published fictional route. Tap **Scan package → Open camera**, allow camera access, and point the rear camera at a printed 4 × 6 label or a PDF displayed on another screen. Confirm the matched package. Practice **Deliver** and the photo and signature controls under **Stop actions**.
5. To test a temporary interruption, keep the scanner open and disconnect Wi-Fi and cellular. Scan or enter a package ID and tap **Queue scan**. Reconnect. Confirm the queued count clears and the movement appears once. Keep the tab open until synchronization finishes.

## Pilot limits

- Offline support covers driver scan verification. Its browser queue stores operation and package identifiers, while importing, warehouse actions, proof capture submission, and final stop completion use a live connection. A cold offline launch shows a reconnection screen.
- The pilot uses one warehouse with configurable locations and a single local PostgreSQL process. Photo and signature files stay in authenticated database storage. Customer tracking shows status and the scheduled window. SMS and email events remain in a held outbox for a future provider.
- Browser verification uses simulated camera input and a mobile viewport. Physical iPhone camera prompts, touch signature, native photo capture, and thermal printer calibration require a device test.
