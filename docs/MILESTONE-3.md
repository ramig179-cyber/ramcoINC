# Delivery OS Milestone 3

Milestone 3 adds commercial management to the existing local pilot. Sign in with the demo Administrator and open **Finance**. To test an employee account, use **Access → Invite a user → Finance**. Finance staff can manage the commercial ledger, retailer billing terms and route costs. Administrators control company targets and tax settings. Retailers see issued invoices and statements for their organization in **Invoices**.

## Checkpoint and preserved data

The tag `checkpoint/milestone-2` points to commit `99e9967`. The stopped development database was copied to `.data/backups/demo-before-milestone-3-20261210-163043/`, and all 1,121 copied files were verified against the originals. Migrations `004_commercial.sql` and `005_retailer_integrations.sql` add tables and policies. Orders, accounts, memberships, package QR identities, delivery events, route assignments, proof and existing warehouse movements remain in their original tables.

## Exercise the commercial workflow

1. In **Finance → Settings**, enter fictional seller and billing details. Tax rates start at zero in the local pilot. Configuring a nonzero GST or QST rate requires the corresponding registration number. A retailer's tax exemptions and payment terms apply to its next invoice draft. GST and QST are calculated separately on the eligible pre-tax totals. [Revenu Québec calculation rules](https://www.revenuquebec.ca/en/businesses/consumption-taxes/gsthst-and-qst/basic-rules-for-applying-the-gsthst-and-qst/types-of-supplies/taxable-supplies/)
2. Configure the retailer's billing cadence, first period and whether to prepare automatic drafts. Weekly and biweekly periods use the configured start. Monthly periods follow the anchor day, with shorter months using their last day. A custom cycle uses a number of days. The local scheduler processes closed periods while the server runs. **Prepare due drafts** runs the same process on demand.
3. In **Invoices**, create a draft using eligible deliveries, individually selected items, or bilingual manual lines. A separate approved charge may remain billable after the delivery itself has been invoiced. Drafts reserve their source deliveries and charges. Canceling an unissued draft releases its sources. Approve the draft, then issue it to assign its number and due date.
4. Open the bilingual invoice PDF. Record a full or partial fictional payment using a bank transfer, cheque, cash or other manual method. Use a credit note to adjust an issued invoice. A refund records money returned against an available credit balance. Review the invoice and CSV account statement as the owning retailer.
5. Record operating expenses against a single route, a truck or general business. Attach a fictional receipt to a one-time expense. Use the recurrence form for recurring costs and stop the recurrence when it ends. Add labour minutes and vehicle estimates in **Route margins**. In **Dispatch**, test an administrator's recorded override for a route below the configured forecast revenue or margin target.

## Reporting and accounting rules

- Revenue represents issued invoice subtotals, less credit-note subtotals in the selected period. Cash represents recorded payments less refunds. Open and overdue receivables include tax and are computed through the selected period end. Recorded operating expenses and issued revenue drive the period's operating surplus and margin.
- Completion and approved-charge dates determine billing eligibility. Completed deliveries reserved in unissued drafts remain visible as unbilled. Drafts and issued invoices use the original order's price components, rate version and discounts. Approved extras retain their approved amount. Additional service rates start empty and can supply suggestions during approval.
- Route forecasts combine order prices and approved charges. Actual billable route revenue uses completed deliveries and approved charges on terminal orders before invoice credits or collection timing. Route margins compare that amount against the known operating costs. A route with incomplete actual inputs is identified in the report.
- Direct expenses apply once to their route. Shared truck or business costs split by service date across applicable routes, with remainder cents assigned consistently. Costs without a matching route remain visible as unallocated. Recorded labour and vehicle expenses take precedence over overlapping rate estimates, and the UI identifies cost amounts based on available inputs. Per-hour amounts use total driver and helper time.
- Tax and payment math uses integer cents. Credits apply the issued invoice's effective tax mix proportionally and reconcile rounding cumulatively. Posted invoices retain source amounts, parties, tax snapshot and immutable numbering. Credit notes and payments have separate ledger entries. Invoice numbers are assigned transactionally on issuance.

## Current limits

- The pilot runs on a single local database and uses one seller profile. Tax settings are configurable and require business review before live billing. The pilot records payment and refund activity manually.
- Period revenue targets apply to the currently selected report range. The dashboard and statements export CSV. Invoice and credit-note PDFs support English and French on the same document.
- Sandbox webhook tests stay on the local instance. The sender supports explicitly allowlisted HTTPS origins. The pilot's allowlist is empty by default, and external delivery requires explicit operator configuration.
- Physical camera, signature, photo and printer checks for the operational pilot are tracked in the [Milestone 2 physical acceptance checklist](MILESTONE-2-PHYSICAL-ACCEPTANCE.md).

See [retailer API and webhook examples](RETAILER-API.md) for scopes, request bodies, and signature verification.
