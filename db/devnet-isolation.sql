-- Operator-only v3 provisioning template. Never run by an app/resident runtime.
-- Identifiers are substituted only from an actual root-loaded strict policy.
CREATE SCHEMA funded_private AUTHORIZATION __OWNER__;
REVOKE ALL ON SCHEMA funded_private FROM PUBLIC;
GRANT USAGE ON SCHEMA funded_private TO __APP__, __WRITER__;
CREATE TABLE funded_private.generation_registry(entity_key TEXT PRIMARY KEY CHECK(entity_key='active'),payload JSONB NOT NULL);
CREATE TABLE funded_private.sealed_entities(bucket TEXT NOT NULL,entity_key TEXT NOT NULL,payload JSONB NOT NULL,PRIMARY KEY(bucket,entity_key),CONSTRAINT sealed_entity_kind CHECK(bucket=ANY(ARRAY['devnetGenerationLaunchPreparations','devnetGenerationSources','appTradeReferralQuotes','appTradeReferralReceipts','referralCodes','referralWallets','referralAttributions','walletAttributionChallenges','walletAttributionRedemptions','custodyMonetaryCaptures','custodyPreparations','custodyPreparationAliases','custodyWalletPartials','launchSetupSources','launchSetupServiceQuotes','launchPromotionQuotes','launchPairedQuotes'])));
ALTER TABLE public.state_entities ADD CONSTRAINT funded_private_no_shadow CHECK(bucket<>ALL(ARRAY['devnetGenerations','devnetGenerationLaunchPreparations','devnetGenerationSources','appTradeReferralQuotes','appTradeReferralReceipts','referralCodes','referralWallets','referralAttributions','walletAttributionChallenges','walletAttributionRedemptions','custodyMonetaryCaptures','custodyPreparations','custodyPreparationAliases','custodyWalletPartials','launchSetupSources','launchSetupServiceQuotes','launchPromotionQuotes','launchPairedQuotes']));
CREATE TABLE funded_private.trade_referral_scans(quote_id TEXT PRIMARY KEY,payload JSONB NOT NULL);
CREATE TABLE funded_private.paired_claim_journal(generation_id TEXT NOT NULL,intent_id TEXT NOT NULL,resource_key TEXT NOT NULL,intent_hash TEXT NOT NULL,revision BIGINT NOT NULL CHECK(revision>0),payload JSONB NOT NULL,PRIMARY KEY(generation_id,intent_id));
CREATE INDEX paired_claim_journal_resource ON funded_private.paired_claim_journal(generation_id,resource_key);
CREATE TABLE funded_private.custody_reservations(reservation_id TEXT PRIMARY KEY,genesis_hash TEXT NOT NULL,authority TEXT NOT NULL,generation_id TEXT NOT NULL,family TEXT NOT NULL,message_hash TEXT NOT NULL,maximum_authority_debit NUMERIC(20,0) NOT NULL,reserved_at_ms BIGINT NOT NULL,terminal_slot BIGINT,terminal_at_ms BIGINT,revision BIGINT NOT NULL CHECK(revision>0),payload JSONB NOT NULL,UNIQUE(genesis_hash,authority,message_hash));
CREATE TABLE funded_private.custody_reservation_aliases(genesis_hash TEXT NOT NULL,authority TEXT NOT NULL,alias_key TEXT NOT NULL,reservation_id TEXT NOT NULL REFERENCES funded_private.custody_reservations(reservation_id),payload JSONB NOT NULL,PRIMARY KEY(genesis_hash,authority,alias_key));

CREATE FUNCTION funded_private.refuse_sealed_change() RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Sealed generation/provenance history cannot change or disappear';END;
$$;
CREATE TRIGGER sealed_history_immutable BEFORE UPDATE OR DELETE ON funded_private.sealed_entities FOR EACH ROW EXECUTE FUNCTION funded_private.refuse_sealed_change();
CREATE TRIGGER sealed_history_no_truncate BEFORE TRUNCATE ON funded_private.sealed_entities FOR EACH STATEMENT EXECUTE FUNCTION funded_private.refuse_sealed_change();
CREATE TRIGGER custody_alias_immutable BEFORE UPDATE OR DELETE ON funded_private.custody_reservation_aliases FOR EACH ROW EXECUTE FUNCTION funded_private.refuse_sealed_change();
CREATE TRIGGER custody_alias_no_truncate BEFORE TRUNCATE ON funded_private.custody_reservation_aliases FOR EACH STATEMENT EXECUTE FUNCTION funded_private.refuse_sealed_change();

CREATE FUNCTION funded_private.guard_trade_scan() RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP<>'UPDATE' OR OLD.payload->>'status'='complete' OR NEW.quote_id<>OLD.quote_id
  OR NEW.payload->'quoteHash' IS DISTINCT FROM OLD.payload->'quoteHash'
  OR NEW.payload->'generationIdentityDigest' IS DISTINCT FROM OLD.payload->'generationIdentityDigest'
  OR NEW.payload->'cutoffSlot' IS DISTINCT FROM OLD.payload->'cutoffSlot'
  OR NEW.payload->'throughBlockTime' IS DISTINCT FROM OLD.payload->'throughBlockTime'
 THEN RAISE EXCEPTION 'Private trade scan identity or completed evidence changed';END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER trade_scan_guard BEFORE UPDATE OR DELETE ON funded_private.trade_referral_scans FOR EACH ROW EXECUTE FUNCTION funded_private.guard_trade_scan();
CREATE TRIGGER trade_scan_no_truncate BEFORE TRUNCATE ON funded_private.trade_referral_scans FOR EACH STATEMENT EXECUTE FUNCTION funded_private.refuse_sealed_change();

CREATE FUNCTION funded_private.guard_custody_row() RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE field TEXT; item JSONB; ordinal BIGINT; prior_transport JSONB; next_transport JSONB;
BEGIN
 IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'Custody history cannot delete or truncate';END IF;
 IF (to_jsonb(NEW)-ARRAY['terminal_slot','terminal_at_ms','revision','payload']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['terminal_slot','terminal_at_ms','revision','payload']) OR NEW.revision<>OLD.revision+1 OR (NEW.payload->>'revision')::BIGINT<>NEW.revision THEN RAISE EXCEPTION 'Custody columns or revision changed';END IF;
 FOREACH field IN ARRAY ARRAY['version','reservationId','request','requestHash','economicHash','messageHash','messageBase64','requiredSigners','walletContributions','quote','maximumAuthorityDebitLamports','reservedAt','signing'] LOOP
  IF OLD.payload->field IS DISTINCT FROM NEW.payload->field THEN RAISE EXCEPTION 'Custody immutable identity changed: %',field;END IF;
 END LOOP;
 FOREACH field IN ARRAY ARRAY['original','terminal','fundingEvent'] LOOP
  IF OLD.payload ? field AND OLD.payload->field IS DISTINCT FROM NEW.payload->field THEN RAISE EXCEPTION 'Custody original/proof changed: %',field;END IF;
 END LOOP;
 FOREACH field IN ARRAY ARRAY['signerInvocations','contributions','aliases'] LOOP
  IF jsonb_typeof(COALESCE(NEW.payload->field,'[]'::JSONB))<>'array' THEN RAISE EXCEPTION 'Custody append history is not an array';END IF;
  FOR item,ordinal IN SELECT value,ordinality FROM jsonb_array_elements(COALESCE(OLD.payload->field,'[]'::JSONB)) WITH ORDINALITY LOOP
   IF item IS DISTINCT FROM NEW.payload->field->(ordinal::INTEGER-1) THEN RAISE EXCEPTION 'Custody append history changed: %',field;END IF;
  END LOOP;
 END LOOP;
 prior_transport=OLD.payload->'transport';next_transport=NEW.payload->'transport';
 IF prior_transport IS NOT NULL AND (next_transport->>'status' IS NULL OR (prior_transport-'status') IS DISTINCT FROM (next_transport-'status') OR NOT(prior_transport->>'status'=next_transport->>'status' OR prior_transport->>'status'='reserved' AND next_transport->>'status' IN('submitted','uncertain'))) THEN RAISE EXCEPTION 'Custody transport cannot reopen';END IF;
 IF NEW.terminal_slot IS DISTINCT FROM (NEW.payload#>>'{terminal,transactionSlot}')::BIGINT OR NEW.terminal_at_ms IS DISTINCT FROM (NEW.payload#>>'{terminal,recordedAt}')::BIGINT THEN RAISE EXCEPTION 'Custody terminal columns differ';END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER custody_history_guard BEFORE UPDATE OR DELETE ON funded_private.custody_reservations FOR EACH ROW EXECUTE FUNCTION funded_private.guard_custody_row();
CREATE TRIGGER custody_history_no_truncate BEFORE TRUNCATE ON funded_private.custody_reservations FOR EACH STATEMENT EXECUTE FUNCTION funded_private.refuse_sealed_change();

CREATE FUNCTION funded_private.guard_paired_row() RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE field TEXT; phase TEXT; prior_phase JSONB; next_phase JSONB;
BEGIN
 IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'Paired original history cannot delete or truncate';END IF;
 IF (to_jsonb(NEW)-ARRAY['revision','payload']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['revision','payload']) OR NEW.revision<>OLD.revision+1 OR (NEW.payload->>'revision')::BIGINT<>NEW.revision THEN RAISE EXCEPTION 'Paired columns or revision changed';END IF;
 FOREACH field IN ARRAY ARRAY['version','generationId','intentId','intentHash','resourceKey','intent','createdAt'] LOOP IF OLD.payload->field IS DISTINCT FROM NEW.payload->field THEN RAISE EXCEPTION 'Paired immutable identity changed';END IF;END LOOP;
 IF OLD.payload ? 'plan' AND OLD.payload->'plan' IS DISTINCT FROM NEW.payload->'plan' THEN RAISE EXCEPTION 'Paired plan changed';END IF;
 IF OLD.payload->>'status' IN('paid','failed','expired') AND OLD.payload->>'status' IS DISTINCT FROM NEW.payload->>'status' THEN RAISE EXCEPTION 'Paired closed intent reopened';END IF;
 FOR phase,prior_phase IN SELECT key,value FROM jsonb_each(COALESCE(OLD.payload->'phases','{}'::JSONB)) LOOP
  next_phase=NEW.payload->'phases'->phase;IF next_phase IS NULL THEN RAISE EXCEPTION 'Paired phase disappeared';END IF;
  FOREACH field IN ARRAY ARRAY['before','beforeHash','messageHash','costQuote','walletApproval','custody','signing','original','proof','unsignedExpiry','failure'] LOOP IF prior_phase ? field AND prior_phase->field IS DISTINCT FROM next_phase->field THEN RAISE EXCEPTION 'Paired original evidence changed';END IF;END LOOP;
  IF prior_phase ? 'transport' AND (next_phase#>>'{transport,status}' IS NULL OR ((prior_phase->'transport')-'status') IS DISTINCT FROM ((next_phase->'transport')-'status') OR NOT(prior_phase#>>'{transport,status}'=next_phase#>>'{transport,status}' OR prior_phase#>>'{transport,status}'='reserved' AND next_phase#>>'{transport,status}' IN('submitted','uncertain'))) THEN RAISE EXCEPTION 'Paired transport reopened';END IF;
 END LOOP;
 RETURN NEW;
END;
$$;
CREATE TRIGGER paired_history_guard BEFORE UPDATE OR DELETE ON funded_private.paired_claim_journal FOR EACH ROW EXECUTE FUNCTION funded_private.guard_paired_row();
CREATE TRIGGER paired_history_no_truncate BEFORE TRUNCATE ON funded_private.paired_claim_journal FOR EACH STATEMENT EXECUTE FUNCTION funded_private.refuse_sealed_change();

CREATE VIEW funded_private.generation_history WITH(security_barrier=true) AS SELECT entity_key,payload FROM funded_private.generation_registry;
CREATE VIEW funded_private.app_sealed_state WITH(security_barrier=true) AS
 SELECT bucket,entity_key,CASE
 WHEN bucket='devnetGenerationSources' THEN jsonb_build_object('version',payload->'version','key',payload->'key','binding',payload->'binding','sourceHash',payload->'sourceHash','native',jsonb_build_object('signature',payload#>'{native,signature}','slot',payload#>'{native,slot}'))
 WHEN bucket='devnetGenerationLaunchPreparations' THEN jsonb_build_object('id',payload->'id','mint',payload->'mint','creator',payload->'creator','kind',payload->'kind','metadataStatementHash',payload->'metadataStatementHash','binding',payload->'binding')
 WHEN bucket IN('referralCodes','referralWallets') THEN jsonb_build_object('wallet',payload->'wallet','code',payload->'code','createdAt',payload->'createdAt')
 WHEN bucket='referralAttributions' THEN jsonb_build_object('wallet',payload->'wallet','inviterWallet',payload->'inviterWallet','inviterCode',payload->'inviterCode','capturedAt',payload->'capturedAt','lock',payload->'lock','status',payload->'status','lockedNone',payload->'lockedNone')
 WHEN bucket='appTradeReferralQuotes' THEN jsonb_build_object('id',payload->'id','cluster',payload->'cluster','trader',payload->'trader','mint',payload->'mint','side',payload->'side','quoteMint',payload->'quoteMint','quoteDecimals',payload->'quoteDecimals','quoteAmountRaw',payload->'quoteAmountRaw','tradeBps',payload->'tradeBps','feeRaw',payload->'feeRaw','treasuryRaw',payload->'treasuryRaw','referralRaw',payload->'referralRaw','createdAt',payload->'createdAt','expiresAt',payload->'expiresAt')
 WHEN bucket='appTradeReferralReceipts' THEN jsonb_build_object('signature',payload->'signature','slot',payload->'slot','blockTime',payload->'blockTime','cluster',payload->'cluster','finalized',payload->'finalized','mint',payload->'mint','feeRaw',payload->'feeRaw') END AS payload
 FROM funded_private.sealed_entities WHERE bucket NOT IN('walletAttributionChallenges','walletAttributionRedemptions','custodyMonetaryCaptures','custodyPreparations','custodyPreparationAliases','custodyWalletPartials','launchSetupSources','launchSetupServiceQuotes','launchPromotionQuotes','launchPairedQuotes');
CREATE VIEW funded_private.custody_history WITH(security_barrier=true) AS
 SELECT reservation_id,genesis_hash,generation_id,authority,family,payload#>>'{request,intentId}' AS intent_id,payload#>>'{request,intentHash}' AS intent_hash,payload#>>'{request,phase}' AS phase,payload#>>'{request,resourceKey}' AS resource_key,message_hash,payload#>>'{original,wireHash}' AS wire_hash,revision,
 ARRAY(SELECT value#>>'{}' FROM jsonb_array_elements(COALESCE(payload->'requiredSigners','[]'::JSONB)) WHERE jsonb_typeof(value)='string' AND value#>>'{}'~'^[1-9A-HJ-NP-Za-km-z]{32,44}$') AS required_signer_public_keys,
 ARRAY(SELECT value->>'publicKey' FROM jsonb_array_elements(COALESCE(payload->'contributions','[]'::JSONB)) WHERE value->>'publicKey'~'^[1-9A-HJ-NP-Za-km-z]{32,44}$') AS contribution_signer_public_keys,
 payload ? 'original' AS original_archived,payload#>>'{transport,status}' AS transport_state,
 CASE WHEN payload#>>'{transport,status}' IN('submitted','uncertain') OR payload#>>'{terminal,outcome}' IN('succeeded','failed') AND terminal_slot>0 THEN payload#>>'{original,signature}' ELSE NULL END AS signature,
 payload#>>'{terminal,outcome}' AS terminal_outcome,terminal_slot,
 CASE WHEN payload ? 'fundingEvent' AND payload#>>'{terminal,outcome}'='succeeded' AND terminal_slot>0 THEN jsonb_build_object('kind',payload#>'{fundingEvent,kind}','signature',payload#>'{fundingEvent,signature}','transactionSlot',payload#>'{fundingEvent,transactionSlot}','mint',payload#>'{fundingEvent,mint}','amount',payload#>'{fundingEvent,amount}') ELSE NULL END AS funding_event
 FROM funded_private.custody_reservations;

REVOKE ALL ON ALL TABLES IN SCHEMA funded_private FROM PUBLIC,__APP__,__WRITER__;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA funded_private FROM PUBLIC,__APP__,__WRITER__;
GRANT SELECT ON funded_private.generation_history,funded_private.app_sealed_state,funded_private.custody_history TO __APP__;
GRANT SELECT ON funded_private.app_sealed_state TO __WRITER__;
GRANT SELECT,INSERT,UPDATE ON funded_private.trade_referral_scans TO __WRITER__;
GRANT SELECT ON funded_private.generation_registry,funded_private.sealed_entities,funded_private.paired_claim_journal,funded_private.custody_reservations,funded_private.custody_reservation_aliases TO __WRITER__;
GRANT INSERT ON funded_private.sealed_entities,funded_private.custody_reservation_aliases TO __WRITER__;
GRANT INSERT,UPDATE ON funded_private.paired_claim_journal,funded_private.custody_reservations TO __WRITER__;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA funded_private TO __WRITER__;
