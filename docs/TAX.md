# GST handling: configuration, not legal advice

All tax logic is in `platform/src/tax/gst.js` and the outlet tax profile (`Org.createOutlet`). **Production configuration must be
reviewed by a qualified tax professional** before invoices are issued to customers.

## What the code does

- Money is integer paise; rates are basis points (1800 = 18%). Rounding is half away from zero on integers.
- Per outlet: `gstin` (format and check digit validated), `stateCode`, `inclusive` (menu prices include GST or not), `roundOff`
  (round payable to the rupee and show the adjustment), allowed rate `slabs` (default 0, 0.25, 3, 5, 12, 18, 28 percent).
- Per item: `rateBps`, `hsn` (HSN/SAC, 4-8 digits; restaurant services are typically SAC 9963). Outlets can override the rate.
- Intra-state supply splits tax equally into CGST and SGST; inter-state (delivery to another state code) uses IGST. Place of
  supply is the delivery address state for delivery orders and the outlet state otherwise.
- Inclusive pricing extracts tax from the gross; discounts reduce the taxable value (allocated across lines with largest remainder).
- Invoice numbers: `<outlet code>-<FY digits>-<6-digit sequence>` (for example `OGC-2627-000123`), 16 characters at most, unique per outlet and financial year
  (April to March, evaluated in IST). A failed commit can leave a gap; explain gaps in filings.
- Credit notes: `CN<code><FY><sequence>`; tax is split pro rata from the invoice. Refunds issue a credit note automatically.
- `Invoices.taxSummary` gives net tax by HSN and rate (invoices less credit notes) for a date range.
- Seller GSTIN missing: the invoice is marked "not a tax invoice".

## Points that need professional review

1. Rate and ITC position for restaurant services (5% without ITC vs 18% with ITC, composition scheme) and for delivery charges, packaging and service charge.
2. Tax on complimentary items (currently taxed at zero because the line is fully discounted) and on discounts given after supply.
3. Advance receipts: event and reservation deposits are recorded as payments against a booking, not as tax invoices. Time-of-supply rules for advances must be confirmed.
4. E-invoicing (IRN/QR) and e-way bills are **not** implemented.
5. Invoice series, round-off presentation, B2B invoices with buyer GSTIN (stored when supplied), and reverse-charge cases.
6. Retention: GST records generally must be kept for years; the retention job never deletes invoices, credit notes or orders.
