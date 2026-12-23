\set ON_ERROR_STOP on
\set QUIET on
-- Migration 9: payments out, reimbursements and approval thresholds are checked by the database.
do $$ declare
  j_inv jsonb := '{"eventKey":"pub:1","lines":[{"account":"expense:x","debit":45000,"credit":0},{"account":"payable:supplier","debit":0,"credit":45000}]}';
  j_cash jsonb := '{"eventKey":"pay:1","lines":[{"account":"bank","debit":45000,"credit":0},{"account":"ar:U1","debit":0,"credit":45000}]}';
  j_pay jsonb := '{"eventKey":"disb:DB-1","lines":[{"account":"payable:supplier","debit":40000,"credit":0},{"account":"bank","debit":0,"credit":40000}]}';
  d_ok jsonb := '{"id":"DB-1","kind":"supplier","amountMinor":40000,"source":"bank","date":"2027-02-10","reference":"SYN-1","by":"mgr","journalId":"J"}';
  base jsonb; nxt jsonb;
begin
  base := jsonb_build_object('journals', jsonb_build_array(j_inv, j_cash), 'disbursements', '[]'::jsonb, 'expenses', '[]'::jsonb);
  nxt := jsonb_build_object('journals', jsonb_build_array(j_inv, j_cash, j_pay), 'disbursements', jsonb_build_array(d_ok), 'expenses', '[]'::jsonb);
  perform b360.check_treasury(base, nxt);
  perform t.ok(true, 'a supplier payment that matches the ledger passes');
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', base, jsonb_set(nxt, '{disbursements,0,amountMinor}', '39000')), 'DISBURSEMENT_MISMATCH', 'the list must equal the ledger');
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', nxt, base), 'HISTORY_REWRITTEN', 'a payment out cannot be removed');
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', base, jsonb_set(nxt, '{disbursements,0,reference}', '""')), 'DISBURSEMENT_INVALID', 'a reference is required');
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', base, jsonb_set(nxt, '{disbursements,0,source}', '"card"')), 'DISBURSEMENT_INVALID', 'only bank, cash or manager');
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', base, nxt #- '{disbursements,0,amountMinor}'), 'DISBURSEMENT_INVALID', 'a payment out without an amount is refused');
  -- paying more than is owed
  nxt := jsonb_build_object('journals', jsonb_build_array(j_inv, j_cash, jsonb_set(jsonb_set(j_pay, '{lines,0,debit}', '46000'), '{lines,1,credit}', '46000')),
                            'disbursements', jsonb_build_array(jsonb_set(d_ok, '{amountMinor}', '46000')), 'expenses', '[]'::jsonb);
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', base, nxt), 'OVERPAID_SUPPLIER', 'cannot pay more than the unpaid invoices');
  -- cash cannot go negative
  nxt := jsonb_build_object('journals', jsonb_build_array(j_inv, '{"eventKey":"disb:DB-2","lines":[{"account":"payable:supplier","debit":100,"credit":0},{"account":"cash","debit":0,"credit":100}]}'::jsonb),
                            'disbursements', jsonb_build_array('{"id":"DB-2","kind":"supplier","amountMinor":100,"source":"cash","date":"2027-02-10","reference":"x","by":"m","journalId":"J"}'::jsonb), 'expenses', '[]'::jsonb);
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', base, nxt), 'CASH_NEGATIVE', 'cash cannot be negative');
  -- approval threshold
  nxt := jsonb_build_object('journals', '[]'::jsonb, 'disbursements', '[]'::jsonb, 'ext', '{"approvals":{"minor":50000}}'::jsonb,
    'expenses', '[{"id":"E1","status":"published","amountMinor":60000,"draftedBy":"treas"}]'::jsonb);
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', '{}', nxt), 'APPROVAL_REQUIRED', 'a big expense needs approval');
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', '{"ext":{"approvals":{"minor":50000}}}', nxt - 'ext'), 'APPROVAL_REQUIRED', 'one save cannot remove the threshold and publish');
  perform t.throws(format('select b360.check_treasury(%L::jsonb, %L::jsonb)', '{}', jsonb_set(nxt, '{expenses,0,approval}', '{"by":"treas"}')), 'APPROVAL_REQUIRED', 'the drafter cannot approve');
  perform b360.check_treasury('{}', jsonb_set(nxt, '{expenses,0,approval}', '{"by":"mgr"}'));
  perform t.ok(true, 'a second person approves');
  perform b360.check_treasury('{}', jsonb_set(nxt, '{expenses,0,amountMinor}', '49999'));
  perform t.ok(true, 'below the threshold nothing is needed');
  perform b360.check_treasury(jsonb_build_object('expenses', nxt -> 'expenses'), nxt);
  perform t.ok(true, 'an expense already published before the threshold is not re-checked');
end $$;
select 'ok';
