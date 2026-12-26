CREATE OR REPLACE FUNCTION check_payout_line_entries()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        DECLARE
          checked_line uuid;
        BEGIN
          IF TG_TABLE_NAME = 'payout_batch_lines' THEN
            checked_line := NEW.id;
          ELSE
            checked_line := NEW.line_id;
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM payout_batch_lines l
            LEFT JOIN payees p ON p.id = l.payee_id
            LEFT JOIN payee_versions v ON v.id = l.payee_version_id
            LEFT JOIN payee_bank_account_versions a ON a.id = l.bank_account_version_id
            LEFT JOIN payout_line_entries c ON c.line_id = l.id
            LEFT JOIN earnings_ledger_entries e ON e.id = c.ledger_entry_id
            LEFT JOIN trip_sessions t ON t.id = e.trip_session_id
            LEFT JOIN assignment_rule_bindings b ON b.assignment_id = t.assignment_id
            WHERE l.id = checked_line
            GROUP BY l.id
            HAVING sum(c.amount) = l.amount
              AND bool_and(coalesce(
                e.driver_profile_id = l.driver_profile_id AND e.currency = l.currency
                AND b.id IS NOT NULL
                AND p.payee_type = CASE WHEN b.fleet_id IS NULL THEN 'driver' ELSE 'fleet' END
                AND p.subject_id = coalesce(b.fleet_id, l.driver_profile_id)
                AND v.payee_id = l.payee_id AND a.payee_version_id = v.id, false))
          ) THEN
            RAISE EXCEPTION 'payout line entries do not make up their line';
          END IF;
          RETURN NULL;
        END;
        $function$;
CREATE OR REPLACE FUNCTION check_payout_recovery_offset()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM trip_sessions s
            JOIN assignment_rule_bindings owed ON owed.assignment_id = s.assignment_id
            JOIN earnings_ledger_entries e ON e.id = NEW.funding_entry_id
            JOIN trip_sessions f ON f.id = e.trip_session_id
            JOIN assignment_rule_bindings paid ON paid.assignment_id = f.assignment_id
            WHERE s.id = NEW.source_trip_id
              AND s.driver_profile_id = NEW.driver_profile_id
              AND e.driver_profile_id = NEW.driver_profile_id
              AND owed.fleet_id IS NOT DISTINCT FROM paid.fleet_id
          ) THEN
            RAISE EXCEPTION 'payout recovery offset crosses payees';
          END IF;
          RETURN NEW;
        END;
        $function$;
CREATE OR REPLACE FUNCTION enforce_liability_reservation_transition()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'liability reservation is durable';
          END IF;
          IF OLD.status = 'released' THEN
            RAISE EXCEPTION 'released liability is immutable';
          END IF;
          IF OLD.id IS DISTINCT FROM NEW.id
             OR OLD.campaign_id IS DISTINCT FROM NEW.campaign_id
             OR OLD.assignment_id IS DISTINCT FROM NEW.assignment_id
             OR OLD.assignment_rule_binding_id IS DISTINCT FROM NEW.assignment_rule_binding_id
             OR OLD.covered_weeks IS DISTINCT FROM NEW.covered_weeks
             OR OLD.weekly_amount IS DISTINCT FROM NEW.weekly_amount
             OR OLD.requested_amount IS DISTINCT FROM NEW.requested_amount
             OR OLD.requested_at IS DISTINCT FROM NEW.requested_at
             OR OLD.formula_version IS DISTINCT FROM NEW.formula_version THEN
            RAISE EXCEPTION 'invalid liability reservation transition';
          END IF;
          IF OLD.status = 'pending_funding' AND NEW.status = 'reserved'
             AND NEW.authorization_id IS NOT NULL
             AND NEW.reserved_amount = NEW.requested_amount
             AND NEW.reserved_at IS NOT NULL
             AND NEW.released_at IS NULL
             AND NEW.release_cancellation_id IS NULL THEN
            RETURN NEW;
          END IF;
          IF OLD.status IN ('pending_funding', 'reserved') AND NEW.status = 'released'
             AND NEW.authorization_id IS NOT DISTINCT FROM OLD.authorization_id
             AND NEW.reserved_amount IS NOT DISTINCT FROM OLD.reserved_amount
             AND NEW.reserved_at IS NOT DISTINCT FROM OLD.reserved_at
             AND NEW.released_at IS NOT NULL
             AND NEW.release_cancellation_id IS NOT NULL THEN
            RETURN NEW;
          END IF;
          RAISE EXCEPTION 'invalid liability reservation transition';
        END;
        $function$;
CREATE OR REPLACE FUNCTION guard_assignment_extension_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
    DECLARE stop_fields text[] := ARRAY['stopped_at', 'stops_at', 'held_amount'];
    BEGIN
      IF TG_OP = 'UPDATE' AND OLD.stopped_at IS NULL AND NEW.stopped_at IS NOT NULL
         AND NEW.held_amount <= OLD.held_amount
         AND to_jsonb(NEW) - stop_fields = to_jsonb(OLD) - stop_fields THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'a job extension is append-only, except for one stop';
    END $function$;
CREATE OR REPLACE FUNCTION guard_campaign_change_request_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'campaign change request is append-only'; END IF; IF NEW.id IS DISTINCT FROM OLD.id OR NEW.campaign_id IS DISTINCT FROM OLD.campaign_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.requested_by_user_id IS DISTINCT FROM OLD.requested_by_user_id OR NEW.client_request_id IS DISTINCT FROM OLD.client_request_id OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint OR NEW.proposed_changes::jsonb IS DISTINCT FROM OLD.proposed_changes::jsonb OR NEW.classifications::jsonb IS DISTINCT FROM OLD.classifications::jsonb OR NEW.impact_preview::jsonb IS DISTINCT FROM OLD.impact_preview::jsonb OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN RAISE EXCEPTION 'campaign change request is append-only'; END IF; IF OLD.reviewed_by_user_id IS NOT NULL AND NOT (OLD.status = 'pending_funding' AND NEW.status = 'rejected') AND (NEW.reviewed_by_user_id IS DISTINCT FROM OLD.reviewed_by_user_id OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at OR NEW.review_reason IS DISTINCT FROM OLD.review_reason) THEN RAISE EXCEPTION 'campaign change review evidence is immutable'; END IF; IF OLD.status IN ('applied', 'rejected') OR NOT ((OLD.status = 'pending_admin' AND NEW.status IN ('pending_admin', 'pending_funding', 'applied', 'rejected')) OR (OLD.status = 'pending_funding' AND NEW.status IN ('pending_funding', 'applied', 'rejected'))) THEN RAISE EXCEPTION 'campaign change transition is invalid'; END IF; RETURN NEW; END $function$;
CREATE OR REPLACE FUNCTION guard_campaign_report()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'campaign reports are append-only'; END IF;
          IF OLD.status = 'ready' OR
             (to_jsonb(NEW) - ARRAY['status','attempts','processing_token','lease_expires_at',
                                   'next_attempt_at','error_code','ready_at']) IS DISTINCT FROM
             (to_jsonb(OLD) - ARRAY['status','attempts','processing_token','lease_expires_at',
                                   'next_attempt_at','error_code','ready_at']) THEN
             RAISE EXCEPTION 'issued report facts are immutable; re-run creates a new report';
          END IF;
          RETURN NEW;
        END $function$;
CREATE OR REPLACE FUNCTION guard_earnings_ledger_entry_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION USING ERRCODE = '55000',
              MESSAGE = 'earnings ledger entries cannot be deleted';
          END IF;
          IF (NEW.id, NEW.payout_calculation_id, NEW.driver_profile_id, NEW.driver_user_id, NEW.campaign_id, NEW.trip_session_id, NEW.vehicle_id, NEW.entry_type, NEW.amount, NEW.currency, NEW.description, NEW.occurred_at, NEW.release_at, NEW.metadata, NEW.created_at)
             IS DISTINCT FROM
             (OLD.id, OLD.payout_calculation_id, OLD.driver_profile_id, OLD.driver_user_id, OLD.campaign_id, OLD.trip_session_id, OLD.vehicle_id, OLD.entry_type, OLD.amount, OLD.currency, OLD.description, OLD.occurred_at, OLD.release_at, OLD.metadata, OLD.created_at) THEN
            RAISE EXCEPTION USING ERRCODE = '55000',
              MESSAGE = 'earnings ledger economic identity is immutable';
          END IF;
          IF NEW.status = OLD.status
             OR (OLD.status = 'pending' AND NEW.status = 'available')
             OR (OLD.status = 'available' AND NEW.status IN ('paid', 'reversed'))
             OR (OLD.status = 'paid' AND NEW.status = 'available') THEN
            RETURN NEW;
          END IF;
          RAISE EXCEPTION USING ERRCODE = '55000',
            MESSAGE = 'unsupported earnings ledger status transition';
        END;
        $function$;
CREATE OR REPLACE FUNCTION guard_installation_evidence_submission_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'installation evidence is append-only';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.assignment_id IS DISTINCT FROM OLD.assignment_id
       OR NEW.campaign_id IS DISTINCT FROM OLD.campaign_id
       OR NEW.driver_profile_id IS DISTINCT FROM OLD.driver_profile_id
       OR NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id
       OR NEW.submitted_by_user_id IS DISTINCT FROM OLD.submitted_by_user_id
       OR NEW.revision IS DISTINCT FROM OLD.revision
       OR NEW.client_request_id IS DISTINCT FROM OLD.client_request_id
       OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint
       OR NEW.device_id IS DISTINCT FROM OLD.device_id
       OR NEW.captured_at IS DISTINCT FROM OLD.captured_at
       OR NEW.required_views::jsonb IS DISTINCT FROM OLD.required_views::jsonb
       OR NEW.metadata::jsonb IS DISTINCT FROM OLD.metadata::jsonb
       OR NEW.creative_id IS DISTINCT FROM OLD.creative_id
       OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
        RAISE EXCEPTION 'installation evidence is append-only';
    END IF;
    RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION guard_kyc_document_retention()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        DECLARE retired_at timestamptz;
        BEGIN
          EXECUTE format('SELECT purged_at FROM %I WHERE id=$1 FOR UPDATE', TG_ARGV[0])
            INTO retired_at USING NEW.submission_id;
          IF retired_at IS NOT NULL THEN
            RAISE EXCEPTION 'purged KYC submission cannot accept documents';
          END IF;
          RETURN NEW;
        END $function$;
CREATE OR REPLACE FUNCTION guard_kyc_payload_retention()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        DECLARE has_documents boolean;
        BEGIN
          IF TG_OP = 'DELETE' THEN
            IF OLD.purged_at IS NOT NULL THEN
              RAISE EXCEPTION 'purged KYC review identity is immutable';
            END IF;
            RETURN OLD;
          END IF;
          IF OLD.purged_at IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
            RAISE EXCEPTION 'purged KYC review identity is immutable';
          END IF;
          IF OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL THEN
            IF OLD.status NOT IN ('rejected', 'expired') OR
              (to_jsonb(NEW) - string_to_array(TG_ARGV[2], ',')) IS DISTINCT FROM
              (to_jsonb(OLD) - string_to_array(TG_ARGV[2], ',')) THEN
              RAISE EXCEPTION 'KYC purge may only clear an eligible terminal payload';
            END IF;
            EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE submission_id=$1)', TG_ARGV[0])
              INTO has_documents USING NEW.id;
            IF has_documents OR NOT EXISTS (
              SELECT 1 FROM audit_events WHERE entity_type=TG_ARGV[1] AND entity_id=NEW.id::text
                AND action=TG_ARGV[1] || '.payload_purge_authorized'
            ) THEN
              RAISE EXCEPTION 'KYC purge requires detached documents and durable audit authority';
            END IF;
          END IF;
          RETURN NEW;
        END $function$;
CREATE OR REPLACE FUNCTION guard_payout_batch_line_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF ROW(NEW.batch_id, NEW.driver_profile_id, NEW.lagos_week_start, NEW.payee_id, NEW.payee_version_id, NEW.bank_account_version_id, NEW.amount, NEW.currency, NEW.instruction, NEW.instruction_fingerprint, NEW.idempotency_key, NEW.created_at)
             IS DISTINCT FROM
             ROW(OLD.batch_id, OLD.driver_profile_id, OLD.lagos_week_start, OLD.payee_id, OLD.payee_version_id, OLD.bank_account_version_id, OLD.amount, OLD.currency, OLD.instruction, OLD.instruction_fingerprint, OLD.idempotency_key, OLD.created_at) THEN
            RAISE EXCEPTION 'payout batch line identity is immutable';
          END IF;
          
          IF NEW.void_reason IS DISTINCT FROM OLD.void_reason
             AND NOT (OLD.status = 'reserved' AND NEW.status = 'void') THEN
            RAISE EXCEPTION 'payout void reason is immutable';
          END IF;
          IF NEW.reversal_event_id IS DISTINCT FROM OLD.reversal_event_id AND NOT (
            OLD.status = 'succeeded' AND NEW.status = 'failed'
            AND EXISTS (
              SELECT 1 FROM payout_line_reconciliation_events e
              WHERE e.id = NEW.reversal_event_id AND e.line_id = NEW.id
                AND e.outcome = 'reversed' AND e.applied
                AND NOT EXISTS (
                  SELECT 1 FROM payout_line_reconciliation_events later
                  WHERE later.line_id = e.line_id AND later.applied AND later.id <> e.id
                    AND later.provider_occurred_at > e.provider_occurred_at
                )
            )
          ) THEN
            RAISE EXCEPTION 'payout reversal evidence is invalid';
          END IF;
          IF NOT (
            OLD.status = NEW.status
            OR (OLD.status = 'reserved' AND NEW.status IN ('submitted', 'void'))
            OR (OLD.status = 'submitted' AND NEW.status IN ('succeeded', 'failed'))
            OR (OLD.status = 'failed' AND NEW.status = 'succeeded')
            OR (OLD.status = 'succeeded' AND NEW.status = 'failed'
                AND NEW.reversal_event_id IS DISTINCT FROM OLD.reversal_event_id)
          ) THEN
            RAISE EXCEPTION 'payout batch line state transition is invalid';
          END IF;
          IF OLD.provider_transfer_reference IS DISTINCT FROM NEW.provider_transfer_reference
             AND NOT (
               OLD.provider_transfer_reference IS NULL
               AND NEW.provider_transfer_reference IS NOT NULL
               AND OLD.status = 'reserved' AND NEW.status = 'submitted'
             ) THEN
            RAISE EXCEPTION 'payout provider transfer reference is immutable';
          END IF;
          IF OLD.reservation_active IS DISTINCT FROM NEW.reservation_active
             AND NOT (
               OLD.reservation_active = true
               AND NEW.reservation_active = false
               AND NEW.status IN ('succeeded', 'failed', 'void')
             ) THEN
            RAISE EXCEPTION 'payout reservation release is invalid';
          END IF;
          RETURN NEW;
        END;
        $function$;
CREATE OR REPLACE FUNCTION guard_payout_line_entry_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF ROW(NEW.line_id, NEW.ledger_entry_id, NEW.amount)
             IS DISTINCT FROM ROW(OLD.line_id, OLD.ledger_entry_id, OLD.amount) THEN
            RAISE EXCEPTION 'payout line entries are immutable';
          END IF;
          RETURN NEW;
        END;
        $function$;
CREATE OR REPLACE FUNCTION guard_payout_submission_intent_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
            BEGIN
              IF ROW(
                NEW.payout_batch_line_id,
                NEW.provider_name,
                NEW.idempotency_key,
                NEW.instruction,
                NEW.instruction_fingerprint,
                NEW.requested_by_user_id,
                NEW.created_at
              ) IS DISTINCT FROM ROW(
                OLD.payout_batch_line_id,
                OLD.provider_name,
                OLD.idempotency_key,
                OLD.instruction,
                OLD.instruction_fingerprint,
                OLD.requested_by_user_id,
                OLD.created_at
              ) THEN
                RAISE EXCEPTION 'payout submission intent identity is immutable';
              END IF;
              IF NOT (
                (OLD.state IN ('pending', 'query_only')
                  AND NEW.state = 'claimed' AND NEW.generation = OLD.generation + 1)
                OR (OLD.state = 'claimed' AND NEW.state = 'claimed'
                  AND NEW.generation = OLD.generation + 1)
                OR (OLD.state = 'claimed'
                  AND NEW.state IN ('pending', 'query_only', 'resolved', 'cancelled')
                  AND NEW.generation = OLD.generation)
                OR (OLD.state = 'pending' AND NEW.state = 'cancelled'
                  AND NEW.generation = OLD.generation)
              ) THEN
                RAISE EXCEPTION 'payout submission intent state transition is invalid';
              END IF;
              RETURN NEW;
            END;
            $function$;
CREATE OR REPLACE FUNCTION guard_signed_location_ping()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF TG_OP = 'INSERT' THEN
            IF EXISTS (
              SELECT 1 FROM location_ping_batches
              WHERE id = NEW.batch_id AND receipt_signature IS NOT NULL
            ) THEN RAISE EXCEPTION 'signed trip ping evidence is immutable'; END IF;
            RETURN NEW;
          ELSIF TG_OP = 'DELETE' THEN
            IF EXISTS (
              SELECT 1 FROM location_ping_batches
              WHERE id = OLD.batch_id AND receipt_signature IS NOT NULL
            ) THEN RAISE EXCEPTION 'signed trip ping evidence is immutable'; END IF;
            RETURN OLD;
          END IF;
          IF EXISTS (
            SELECT 1 FROM location_ping_batches
            WHERE id IN (OLD.batch_id, NEW.batch_id) AND receipt_signature IS NOT NULL
          ) THEN RAISE EXCEPTION 'signed trip ping evidence is immutable'; END IF;
          RETURN NEW;
        END; $function$;
CREATE OR REPLACE FUNCTION guard_stored_object_deletion_receipt()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'stored-object deletion receipts are append-only';
          END IF;
          IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
             OR NEW.subject_user_id IS DISTINCT FROM OLD.subject_user_id
             OR NEW.owner_type IS DISTINCT FROM OLD.owner_type
             OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
             OR NEW.storage_key IS DISTINCT FROM OLD.storage_key
             OR NEW.storage_key_sha256 IS DISTINCT FROM OLD.storage_key_sha256
             OR NEW.object_checksum_sha256 IS DISTINCT FROM OLD.object_checksum_sha256
             OR NEW.reason IS DISTINCT FROM OLD.reason
             OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint
             OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
            RAISE EXCEPTION 'stored-object deletion identity is immutable';
          END IF;
          IF NEW.state IS DISTINCT FROM OLD.state
             AND NOT (
               (OLD.state = 'pending' AND NEW.state = 'provider_deleted')
               OR (OLD.state = 'provider_deleted' AND NEW.state = 'completed')
             ) THEN
            RAISE EXCEPTION 'stored-object deletion state transition is invalid';
          END IF;
          IF NEW.state IS NOT DISTINCT FROM OLD.state
             AND (NEW.provider_deleted_at IS DISTINCT FROM OLD.provider_deleted_at
                  OR NEW.completed_at IS DISTINCT FROM OLD.completed_at) THEN
            RAISE EXCEPTION 'stored-object deletion receipt timestamps are write-once';
          END IF;
          IF OLD.state = 'pending' AND NEW.state = 'provider_deleted'
             AND (OLD.provider_deleted_at IS NOT NULL
                  OR NEW.provider_deleted_at IS NULL
                  OR NEW.completed_at IS DISTINCT FROM OLD.completed_at) THEN
            RAISE EXCEPTION 'stored-object deletion receipt timestamps are write-once';
          END IF;
          IF OLD.state = 'provider_deleted' AND NEW.state = 'completed'
             AND (OLD.completed_at IS NOT NULL
                  OR NEW.completed_at IS NULL
                  OR NEW.provider_deleted_at IS DISTINCT FROM OLD.provider_deleted_at) THEN
            RAISE EXCEPTION 'stored-object deletion receipt timestamps are write-once';
          END IF;
          RETURN NEW;
        END;
        $function$;
CREATE OR REPLACE FUNCTION guard_trip_batch_receipt()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            IF OLD.receipt_signature IS NOT NULL AND (
              EXISTS (SELECT 1 FROM location_pings WHERE batch_id = OLD.id) OR
              NOT EXISTS (
                SELECT 1 FROM data_purge_audit
                WHERE event = 'dropped'
                  AND range_from IS NOT NULL
                  AND range_to IS NOT NULL
                  AND OLD.received_at >= range_from
                  AND OLD.received_at < range_to
              )
            )
            THEN RAISE EXCEPTION 'trip batch receipt is immutable'; END IF;
            RETURN OLD;
          END IF;
          IF OLD.receipt_signature IS NOT NULL AND (
            NEW.trip_session_id IS DISTINCT FROM OLD.trip_session_id OR
            NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR
            NEW.batch_sequence IS DISTINCT FROM OLD.batch_sequence OR
            NEW.payload_hash_version IS DISTINCT FROM OLD.payload_hash_version OR
            NEW.payload_hash IS DISTINCT FROM OLD.payload_hash OR
            NEW.pings_submitted IS DISTINCT FROM OLD.pings_submitted OR
            NEW.pings_accepted IS DISTINCT FROM OLD.pings_accepted OR
            NEW.pings_rejected IS DISTINCT FROM OLD.pings_rejected OR
            NEW.evidence_scope IS DISTINCT FROM OLD.evidence_scope OR
            NEW.receipt_format_version IS DISTINCT FROM OLD.receipt_format_version OR
            NEW.receipt_key_version IS DISTINCT FROM OLD.receipt_key_version OR
            NEW.receipt_signature IS DISTINCT FROM OLD.receipt_signature OR
            NEW.receipt_outcome IS DISTINCT FROM OLD.receipt_outcome OR
            NEW.received_at IS DISTINCT FROM OLD.received_at OR
            NEW.metadata IS DISTINCT FROM OLD.metadata
          ) THEN RAISE EXCEPTION 'trip batch receipt is immutable'; END IF;
          RETURN NEW;
        END; $function$;
CREATE OR REPLACE FUNCTION guard_trip_evidence_manifest()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF OLD.evidence_manifest_root_sha256 IS NOT NULL AND (
            NEW.evidence_manifest_version IS DISTINCT FROM OLD.evidence_manifest_version OR
            NEW.evidence_manifest_root_sha256 IS DISTINCT FROM OLD.evidence_manifest_root_sha256 OR
            NEW.evidence_manifest_batch_count IS DISTINCT FROM OLD.evidence_manifest_batch_count OR
            NEW.evidence_manifest_ping_count IS DISTINCT FROM OLD.evidence_manifest_ping_count OR
            NEW.evidence_manifest_committed_at IS DISTINCT FROM OLD.evidence_manifest_committed_at
          ) THEN RAISE EXCEPTION 'trip evidence manifest header is immutable'; END IF;
          IF OLD.evidence_manifest_complete AND NOT NEW.evidence_manifest_complete
          THEN RAISE EXCEPTION 'trip evidence completeness is one-way'; END IF;
          IF OLD.evidence_manifest_verified_at IS NOT NULL AND (
            NEW.evidence_manifest_verified_at IS DISTINCT FROM OLD.evidence_manifest_verified_at OR
            NEW.evidence_manifest_receipt_format_version IS DISTINCT FROM
              OLD.evidence_manifest_receipt_format_version OR
            NEW.evidence_manifest_receipt_key_version IS DISTINCT FROM
              OLD.evidence_manifest_receipt_key_version OR
            NEW.evidence_manifest_receipt_signature IS DISTINCT FROM
              OLD.evidence_manifest_receipt_signature
          ) THEN RAISE EXCEPTION 'trip evidence verification receipt is immutable'; END IF;
          IF OLD.grace_expired_at IS NOT NULL AND
             NEW.grace_expired_at IS DISTINCT FROM OLD.grace_expired_at
          THEN RAISE EXCEPTION 'trip evidence grace marker is immutable'; END IF;
          RETURN NEW;
        END; $function$;
CREATE OR REPLACE FUNCTION prevent_assignment_activity_flag_event_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN RAISE EXCEPTION 'assignment activity flag evidence is append-only'; END; $function$;
CREATE OR REPLACE FUNCTION prevent_assignment_rule_binding_evidence_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
            IF to_jsonb(OLD) IS DISTINCT FROM to_jsonb(NEW) THEN
                RAISE EXCEPTION 'assignment rule binding evidence is immutable';
            END IF;
            RETURN NEW;
        END;
        $function$;
CREATE OR REPLACE FUNCTION prevent_campaign_activation_event_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN RAISE EXCEPTION 'campaign activation events are append-only'; END; $function$;
CREATE OR REPLACE FUNCTION prevent_campaign_assignment_offer_evidence_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN IF OLD.offer_terms::text IS DISTINCT FROM NEW.offer_terms::text OR OLD.offer_terms_sha256 IS DISTINCT FROM NEW.offer_terms_sha256 OR OLD.expires_at IS DISTINCT FROM NEW.expires_at OR (OLD.status IN ('accepted', 'declined', 'expired', 'active', 'deactivated', 'cancelled', 'completed') AND (OLD.accepted_at IS DISTINCT FROM NEW.accepted_at OR OLD.declined_at IS DISTINCT FROM NEW.declined_at OR OLD.expired_at IS DISTINCT FROM NEW.expired_at)) THEN RAISE EXCEPTION 'campaign assignment offer evidence is immutable'; END IF; RETURN NEW; END; $function$;
CREATE OR REPLACE FUNCTION protect_issued_invoice()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF TG_OP = 'DELETE' OR OLD.issued_at IS NOT NULL THEN
            RAISE EXCEPTION 'issued invoice is immutable';
          END IF;
          RETURN NEW;
        END;
        $function$;
CREATE OR REPLACE FUNCTION reject_audit_subject_resolution_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN
          RAISE EXCEPTION 'audit subject resolutions are append-only';
        END $function$;
CREATE OR REPLACE FUNCTION reject_commercial_authority_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          RAISE EXCEPTION 'commercial quotation authority is append-only';
        END;
        $function$;
CREATE OR REPLACE FUNCTION reject_data_purge_audit_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
            BEGIN
                RAISE EXCEPTION 'data purge audit is immutable' USING ERRCODE = '55000';
                RETURN NULL;
            END;
            $function$;
CREATE OR REPLACE FUNCTION reject_driver_kyc_review_decision_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN RAISE EXCEPTION 'driver KYC review decisions are append-only'; END; $function$;
CREATE OR REPLACE FUNCTION reject_exposure_score_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN RAISE EXCEPTION 'exposure scores are append-only'; END; $function$;
CREATE OR REPLACE FUNCTION reject_location_ping_batch_disposition_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
            BEGIN
              IF (OLD.receipt_signature IS NOT NULL OR OLD.rejection_digest IS NOT NULL)
                 AND (NEW.rejection_digest, NEW.rejection_manifest)
                     IS DISTINCT FROM (OLD.rejection_digest, OLD.rejection_manifest) THEN
                RAISE EXCEPTION USING ERRCODE = '55000',
                  MESSAGE = 'location ping batch dispositions are immutable';
              END IF;
              RETURN NEW;
            END;
            $function$;
CREATE OR REPLACE FUNCTION reject_measurement_evidence_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          RAISE EXCEPTION 'measurement evidence is append-only';
        END;
        $function$;
CREATE OR REPLACE FUNCTION reject_notification_evidence_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'notification evidence is append-only';
          END IF;
          IF NEW.recipient_user_id IS DISTINCT FROM OLD.recipient_user_id
             OR NEW.type_key IS DISTINCT FROM OLD.type_key
             OR NEW.template_version IS DISTINCT FROM OLD.template_version
             OR NEW.channel IS DISTINCT FROM OLD.channel
             OR NEW.payload IS DISTINCT FROM OLD.payload
             OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key
             OR NEW.dedupe_fingerprint IS DISTINCT FROM OLD.dedupe_fingerprint
             OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
            RAISE EXCEPTION 'notification evidence fields are immutable';
          END IF;
          RETURN NEW;
        END;
        $function$;
CREATE OR REPLACE FUNCTION reject_payee_payout_verification_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN RAISE EXCEPTION 'payout bank-account verifications are append-only'; END; $function$;
CREATE OR REPLACE FUNCTION reject_payout_authority_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
            BEGIN
              RAISE EXCEPTION USING ERRCODE = '55000',
                MESSAGE = TG_TABLE_NAME || ' is immutable payout authority';
            END;
            $function$;
CREATE OR REPLACE FUNCTION reject_payout_recovery_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN
        RAISE EXCEPTION 'Payout recovery offsets are immutable';
        END; $function$;
CREATE OR REPLACE FUNCTION reject_payout_submission_history_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
            BEGIN
              RAISE EXCEPTION 'payout submission history is append-only';
            END;
            $function$;
CREATE OR REPLACE FUNCTION reject_receipt_authority_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          RAISE EXCEPTION 'receipt authority is append-only';
        END;
        $function$;
CREATE OR REPLACE FUNCTION reject_reference_to_deleting_stored_object()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        BEGIN
          PERFORM id FROM stored_files WHERE id = NEW.stored_file_id FOR UPDATE;
          IF EXISTS (
            SELECT 1 FROM stored_object_deletions
            WHERE stored_file_id = NEW.stored_file_id AND state <> 'completed'
          ) THEN
            RAISE EXCEPTION 'stored object has an active deletion intent';
          END IF;
          RETURN NEW;
        END;
        $function$;
CREATE OR REPLACE FUNCTION reject_report_artifact_file_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN IF EXISTS (SELECT 1 FROM report_artifacts WHERE stored_file_id = OLD.id) THEN RAISE EXCEPTION 'report artifact stored file is immutable'; END IF; IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW; END; $function$;
CREATE OR REPLACE FUNCTION reject_report_artifact_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN RAISE EXCEPTION 'report artifacts are immutable'; END; $function$;
CREATE OR REPLACE FUNCTION reject_report_issuance_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN RAISE EXCEPTION 'report issuances are append-only'; END; $function$;
CREATE OR REPLACE FUNCTION reject_report_issuance_frozen_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN IF ROW(NEW.organization_id,
          NEW.campaign_id,
          NEW.measurement_run_id,
          NEW.requested_by_user_id,
          NEW.client_request_id,
          NEW.request_fingerprint,
          NEW.reissue_of_id,
          NEW.version,
          NEW.snapshot,
          NEW.snapshot_sha256,
          NEW.authority_fingerprint,
          NEW.input_manifest_sha256,
          NEW.result_manifest_sha256,
          NEW.proof_manifest_sha256,
          NEW.report_snapshot_sha256,
          NEW.schema_version,
          NEW.renderer_version,
          NEW.method_revision,
          NEW.synthetic,
          NEW.created_at)
          IS DISTINCT FROM ROW(
          OLD.organization_id,
          OLD.campaign_id,
          OLD.measurement_run_id,
          OLD.requested_by_user_id,
          OLD.client_request_id,
          OLD.request_fingerprint,
          OLD.reissue_of_id,
          OLD.version,
          OLD.snapshot,
          OLD.snapshot_sha256,
          OLD.authority_fingerprint,
          OLD.input_manifest_sha256,
          OLD.result_manifest_sha256,
          OLD.proof_manifest_sha256,
          OLD.report_snapshot_sha256,
          OLD.schema_version,
          OLD.renderer_version,
          OLD.method_revision,
          OLD.synthetic,
          OLD.created_at)
          THEN RAISE EXCEPTION 'report issuance frozen authority is immutable';
          END IF; RETURN NEW; END; $function$;
CREATE OR REPLACE FUNCTION reject_trip_evidence_adjudication_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
            BEGIN
              IF OLD.evidence_adjudicated_at IS NOT NULL
                 AND (
                   NEW.evidence_adjudicated_at,
                   NEW.evidence_adjudication_outcome,
                   NEW.evidence_adjudication_receipt_format_version,
                   NEW.evidence_adjudication_receipt_key_version,
                   NEW.evidence_adjudication_receipt_signature
                 ) IS DISTINCT FROM (
                   OLD.evidence_adjudicated_at,
                   OLD.evidence_adjudication_outcome,
                   OLD.evidence_adjudication_receipt_format_version,
                   OLD.evidence_adjudication_receipt_key_version,
                   OLD.evidence_adjudication_receipt_signature
                 ) THEN
                RAISE EXCEPTION USING ERRCODE = '55000',
                  MESSAGE = 'trip evidence adjudications are immutable';
              END IF;
              RETURN NEW;
            END;
            $function$;
CREATE OR REPLACE FUNCTION reject_trip_manifest_entry_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
        DECLARE
          committed_at_value timestamptz;
        BEGIN
          IF TG_OP = 'INSERT' THEN
            SELECT evidence_manifest_committed_at INTO committed_at_value
            FROM trip_sessions
            WHERE id = NEW.trip_session_id
            FOR UPDATE;
            IF committed_at_value IS NOT NULL
            THEN RAISE EXCEPTION 'trip evidence manifest entries are immutable'; END IF;
            RETURN NEW;
          END IF;
          RAISE EXCEPTION 'trip evidence manifest entries are immutable';
        END;
        $function$;
CREATE OR REPLACE FUNCTION reject_vehicle_evidence_document_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN RAISE EXCEPTION 'vehicle evidence documents are immutable'; END; $function$;
CREATE OR REPLACE FUNCTION reject_vehicle_evidence_snapshot_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN IF OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL THEN RETURN NEW; END IF; IF ROW(NEW.vehicle_id, NEW.version, NEW.client_request_id, NEW.created_by_user_id, NEW.snapshot_trusted, NEW.plate_number_snapshot, NEW.plate_number_normalized_snapshot, NEW.plate_country_code_snapshot, NEW.vehicle_type_snapshot, NEW.make_snapshot, NEW.model_snapshot, NEW.year_snapshot, NEW.color_snapshot) IS DISTINCT FROM ROW(OLD.vehicle_id, OLD.version, OLD.client_request_id, OLD.created_by_user_id, OLD.snapshot_trusted, OLD.plate_number_snapshot, OLD.plate_number_normalized_snapshot, OLD.plate_country_code_snapshot, OLD.vehicle_type_snapshot, OLD.make_snapshot, OLD.model_snapshot, OLD.year_snapshot, OLD.color_snapshot) THEN RAISE EXCEPTION 'vehicle evidence snapshots are immutable'; END IF; RETURN NEW; END; $function$;
CREATE OR REPLACE FUNCTION reject_vehicle_review_decision_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN RAISE EXCEPTION 'vehicle review decisions are append-only'; END; $function$;
CREATE TRIGGER assignment_activity_flag_events_append_only BEFORE DELETE OR UPDATE ON assignment_activity_flag_events FOR EACH ROW EXECUTE FUNCTION prevent_assignment_activity_flag_event_mutation();
CREATE TRIGGER assignment_extension_guard BEFORE DELETE OR UPDATE ON assignment_extensions FOR EACH ROW EXECUTE FUNCTION guard_assignment_extension_mutation();
CREATE TRIGGER assignment_rule_binding_offer_evidence_immutable BEFORE UPDATE ON assignment_rule_bindings FOR EACH ROW EXECUTE FUNCTION prevent_assignment_rule_binding_evidence_mutation();
CREATE TRIGGER trg_assignment_rule_bindings_immutable BEFORE DELETE OR UPDATE ON assignment_rule_bindings FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_authority_mutation();
ALTER TABLE assignment_rule_bindings ENABLE ALWAYS TRIGGER trg_assignment_rule_bindings_immutable;
CREATE TRIGGER trg_assignment_rule_bindings_no_truncate BEFORE TRUNCATE ON assignment_rule_bindings FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_authority_mutation();
ALTER TABLE assignment_rule_bindings ENABLE ALWAYS TRIGGER trg_assignment_rule_bindings_no_truncate;
CREATE TRIGGER audit_subject_resolution_immutable BEFORE DELETE OR UPDATE ON audit_event_subject_resolutions FOR EACH ROW EXECUTE FUNCTION reject_audit_subject_resolution_mutation();
ALTER TABLE audit_event_subject_resolutions ENABLE ALWAYS TRIGGER audit_subject_resolution_immutable;
CREATE TRIGGER audit_subject_resolution_no_truncate BEFORE TRUNCATE ON audit_event_subject_resolutions FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_subject_resolution_mutation();
ALTER TABLE audit_event_subject_resolutions ENABLE ALWAYS TRIGGER audit_subject_resolution_no_truncate;
CREATE TRIGGER budget_campaign_transitions_append_only BEFORE DELETE OR UPDATE ON budget_campaign_transitions FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER campaign_activation_events_append_only BEFORE DELETE OR UPDATE ON campaign_activation_events FOR EACH ROW EXECUTE FUNCTION prevent_campaign_activation_event_mutation();
CREATE TRIGGER campaign_assignment_offer_evidence_immutable BEFORE UPDATE ON campaign_assignments FOR EACH ROW EXECUTE FUNCTION prevent_campaign_assignment_offer_evidence_mutation();
CREATE TRIGGER campaign_cancellation_settlement_revisions_append_only BEFORE DELETE OR UPDATE ON campaign_cancellation_settlement_revisions FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER campaign_cancellations_append_only BEFORE DELETE OR UPDATE ON campaign_cancellations FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER campaign_change_request_guard BEFORE DELETE OR UPDATE ON campaign_change_requests FOR EACH ROW EXECUTE FUNCTION guard_campaign_change_request_mutation();
CREATE TRIGGER campaign_change_revisions_append_only BEFORE DELETE OR UPDATE ON campaign_change_revisions FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER trg_campaign_creatives_deletion_fence BEFORE INSERT OR UPDATE OF stored_file_id ON campaign_creatives FOR EACH ROW EXECUTE FUNCTION reject_reference_to_deleting_stored_object();
CREATE TRIGGER campaign_financial_authorizations_append_only BEFORE DELETE OR UPDATE ON campaign_financial_authorizations FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER campaign_liability_reservations_transition BEFORE DELETE OR UPDATE ON campaign_liability_reservations FOR EACH ROW EXECUTE FUNCTION enforce_liability_reservation_transition();
CREATE TRIGGER trg_campaign_payout_rule_revisions_immutable BEFORE DELETE OR UPDATE ON campaign_payout_rule_revisions FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_authority_mutation();
ALTER TABLE campaign_payout_rule_revisions ENABLE ALWAYS TRIGGER trg_campaign_payout_rule_revisions_immutable;
CREATE TRIGGER trg_campaign_payout_rule_revisions_no_truncate BEFORE TRUNCATE ON campaign_payout_rule_revisions FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_authority_mutation();
ALTER TABLE campaign_payout_rule_revisions ENABLE ALWAYS TRIGGER trg_campaign_payout_rule_revisions_no_truncate;
CREATE TRIGGER campaign_reports_immutable BEFORE DELETE OR UPDATE ON campaign_reports FOR EACH ROW EXECUTE FUNCTION guard_campaign_report();
CREATE TRIGGER campaign_review_events_append_only BEFORE DELETE OR UPDATE ON campaign_review_events FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER commercial_quotation_revisions_append_only BEFORE DELETE OR UPDATE ON commercial_quotation_revisions FOR EACH ROW EXECUTE FUNCTION reject_commercial_authority_mutation();
CREATE TRIGGER commercial_terms_append_only BEFORE DELETE OR UPDATE ON commercial_terms FOR EACH ROW EXECUTE FUNCTION reject_commercial_authority_mutation();
CREATE TRIGGER creative_review_events_append_only BEFORE DELETE OR UPDATE ON creative_review_events FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER data_purge_audit_immutable BEFORE DELETE OR UPDATE OR TRUNCATE ON data_purge_audit FOR EACH STATEMENT EXECUTE FUNCTION reject_data_purge_audit_mutation();
ALTER TABLE data_purge_audit ENABLE ALWAYS TRIGGER data_purge_audit_immutable;
CREATE TRIGGER a_driver_kyc_documents_parent_retention BEFORE INSERT OR UPDATE ON driver_kyc_documents FOR EACH ROW EXECUTE FUNCTION guard_kyc_document_retention('driver_kyc_submissions');
ALTER TABLE driver_kyc_documents ENABLE ALWAYS TRIGGER a_driver_kyc_documents_parent_retention;
CREATE TRIGGER trg_driver_kyc_documents_deletion_fence BEFORE INSERT OR UPDATE OF stored_file_id ON driver_kyc_documents FOR EACH ROW EXECUTE FUNCTION reject_reference_to_deleting_stored_object();
CREATE TRIGGER driver_kyc_review_decisions_immutable BEFORE DELETE OR UPDATE ON driver_kyc_review_decisions FOR EACH ROW EXECUTE FUNCTION reject_driver_kyc_review_decision_mutation();
CREATE TRIGGER a_driver_kyc_submissions_payload_retention BEFORE DELETE OR UPDATE ON driver_kyc_submissions FOR EACH ROW EXECUTE FUNCTION guard_kyc_payload_retention('driver_kyc_documents', 'driver_kyc_submission', 'encrypted_nin,encryption_algorithm,encryption_key_version,nin_last_four,purged_at');
ALTER TABLE driver_kyc_submissions ENABLE ALWAYS TRIGGER a_driver_kyc_submissions_payload_retention;
CREATE TRIGGER trg_earnings_ledger_entries_guard BEFORE DELETE OR UPDATE ON earnings_ledger_entries FOR EACH ROW EXECUTE FUNCTION guard_earnings_ledger_entry_mutation();
ALTER TABLE earnings_ledger_entries ENABLE ALWAYS TRIGGER trg_earnings_ledger_entries_guard;
CREATE TRIGGER trg_earnings_ledger_entries_no_truncate BEFORE TRUNCATE ON earnings_ledger_entries FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_authority_mutation();
ALTER TABLE earnings_ledger_entries ENABLE ALWAYS TRIGGER trg_earnings_ledger_entries_no_truncate;
CREATE TRIGGER expedited_production_waivers_append_only BEFORE DELETE OR UPDATE ON expedited_production_waivers FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER exposure_scores_immutable BEFORE DELETE OR UPDATE ON exposure_scores FOR EACH ROW EXECUTE FUNCTION reject_exposure_score_mutation();
CREATE TRIGGER financial_authorization_allocations_append_only BEFORE DELETE OR UPDATE ON financial_authorization_allocations FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER installation_evidence_photos_append_only BEFORE DELETE OR UPDATE ON installation_evidence_photos FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER trg_installation_evidence_photos_deletion_fence BEFORE INSERT OR UPDATE OF stored_file_id ON installation_evidence_photos FOR EACH ROW EXECUTE FUNCTION reject_reference_to_deleting_stored_object();
CREATE TRIGGER installation_evidence_submission_guard BEFORE DELETE OR UPDATE ON installation_evidence_submissions FOR EACH ROW EXECUTE FUNCTION guard_installation_evidence_submission_mutation();
CREATE TRIGGER invoice_corrections_append_only BEFORE DELETE OR UPDATE ON invoice_corrections FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER invoice_issuer_profiles_append_only BEFORE DELETE OR UPDATE ON invoice_issuer_profiles FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER invoices_issued_immutable BEFORE DELETE OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION protect_issued_invoice();
CREATE TRIGGER trg_location_ping_batch_disposition_immutable BEFORE UPDATE ON location_ping_batches FOR EACH ROW EXECUTE FUNCTION reject_location_ping_batch_disposition_mutation();
CREATE TRIGGER trip_batch_receipt_guard BEFORE DELETE OR UPDATE ON location_ping_batches FOR EACH ROW EXECUTE FUNCTION guard_trip_batch_receipt();
CREATE TRIGGER signed_location_ping_guard BEFORE INSERT OR DELETE OR UPDATE ON location_pings FOR EACH ROW EXECUTE FUNCTION guard_signed_location_ping();
CREATE TRIGGER measurement_run_proof_bindings_immutable BEFORE DELETE OR UPDATE ON measurement_run_proof_bindings FOR EACH ROW EXECUTE FUNCTION reject_measurement_evidence_mutation();
CREATE TRIGGER measurement_runs_immutable BEFORE DELETE OR UPDATE ON measurement_runs FOR EACH ROW EXECUTE FUNCTION reject_measurement_evidence_mutation();
CREATE TRIGGER notifications_evidence_immutable BEFORE DELETE OR UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION reject_notification_evidence_mutation();
CREATE TRIGGER payee_bank_account_payout_verifications_immutable BEFORE DELETE OR UPDATE ON payee_bank_account_payout_verifications FOR EACH ROW EXECUTE FUNCTION reject_payee_payout_verification_mutation();
CREATE TRIGGER payment_gateway_events_append_only BEFORE DELETE OR UPDATE ON payment_gateway_events FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER payment_gateway_processing_attempts_append_only BEFORE DELETE OR UPDATE ON payment_gateway_processing_attempts FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER payment_receipts_append_only BEFORE DELETE OR UPDATE ON payment_receipts FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER payout_batch_lines_guarded BEFORE UPDATE ON payout_batch_lines FOR EACH ROW EXECUTE FUNCTION guard_payout_batch_line_mutation();
CREATE TRIGGER payout_batch_lines_no_delete BEFORE DELETE ON payout_batch_lines FOR EACH ROW EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER payout_batch_lines_no_truncate BEFORE TRUNCATE ON payout_batch_lines FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE CONSTRAINT TRIGGER payout_batch_lines_sum AFTER INSERT ON payout_batch_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payout_line_entries();
CREATE TRIGGER trg_payout_calculations_immutable BEFORE DELETE OR UPDATE ON payout_calculations FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_authority_mutation();
ALTER TABLE payout_calculations ENABLE ALWAYS TRIGGER trg_payout_calculations_immutable;
CREATE TRIGGER trg_payout_calculations_no_truncate BEFORE TRUNCATE ON payout_calculations FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_authority_mutation();
ALTER TABLE payout_calculations ENABLE ALWAYS TRIGGER trg_payout_calculations_no_truncate;
CREATE TRIGGER payout_line_entries_guarded BEFORE UPDATE ON payout_line_entries FOR EACH ROW EXECUTE FUNCTION guard_payout_line_entry_mutation();
CREATE TRIGGER payout_line_entries_no_delete BEFORE DELETE ON payout_line_entries FOR EACH ROW EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER payout_line_entries_no_truncate BEFORE TRUNCATE ON payout_line_entries FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE CONSTRAINT TRIGGER payout_line_entries_sum AFTER INSERT ON payout_line_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payout_line_entries();
CREATE TRIGGER payout_recovery_offsets_immutable BEFORE DELETE OR UPDATE ON payout_recovery_offsets FOR EACH ROW EXECUTE FUNCTION reject_payout_recovery_mutation();
CREATE TRIGGER payout_recovery_offsets_one_payee BEFORE INSERT ON payout_recovery_offsets FOR EACH ROW EXECUTE FUNCTION check_payout_recovery_offset();
CREATE TRIGGER payout_submission_attempts_no_delete BEFORE DELETE ON payout_submission_attempts FOR EACH ROW EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER payout_submission_attempts_no_truncate BEFORE TRUNCATE ON payout_submission_attempts FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER payout_submission_attempts_no_update BEFORE UPDATE ON payout_submission_attempts FOR EACH ROW EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER payout_submission_intents_guarded BEFORE UPDATE ON payout_submission_intents FOR EACH ROW EXECUTE FUNCTION guard_payout_submission_intent_mutation();
CREATE TRIGGER payout_submission_intents_no_delete BEFORE DELETE ON payout_submission_intents FOR EACH ROW EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER payout_submission_intents_no_truncate BEFORE TRUNCATE ON payout_submission_intents FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER payout_submission_observations_no_delete BEFORE DELETE ON payout_submission_observations FOR EACH ROW EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER payout_submission_observations_no_truncate BEFORE TRUNCATE ON payout_submission_observations FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER payout_submission_observations_no_update BEFORE UPDATE ON payout_submission_observations FOR EACH ROW EXECUTE FUNCTION reject_payout_submission_history_mutation();
CREATE TRIGGER production_starts_append_only BEFORE DELETE OR UPDATE ON production_starts FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER receipt_allocations_append_only BEFORE DELETE OR UPDATE ON receipt_allocations FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER receipt_lifecycle_events_append_only BEFORE DELETE OR UPDATE ON receipt_lifecycle_events FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER receipt_non_receipts_append_only BEFORE DELETE OR UPDATE ON receipt_non_receipts FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER refund_settlements_append_only BEFORE DELETE OR UPDATE ON refund_settlements FOR EACH ROW EXECUTE FUNCTION reject_receipt_authority_mutation();
CREATE TRIGGER report_artifacts_immutable BEFORE DELETE OR UPDATE ON report_artifacts FOR EACH ROW EXECUTE FUNCTION reject_report_artifact_mutation();
CREATE TRIGGER trg_report_artifacts_deletion_fence BEFORE INSERT OR UPDATE OF stored_file_id ON report_artifacts FOR EACH ROW EXECUTE FUNCTION reject_reference_to_deleting_stored_object();
CREATE TRIGGER report_issuances_frozen_immutable BEFORE UPDATE ON report_issuances FOR EACH ROW EXECUTE FUNCTION reject_report_issuance_frozen_mutation();
CREATE TRIGGER report_issuances_no_delete BEFORE DELETE ON report_issuances FOR EACH ROW EXECUTE FUNCTION reject_report_issuance_delete();
CREATE TRIGGER report_artifact_files_immutable BEFORE DELETE OR UPDATE ON stored_files FOR EACH ROW EXECUTE FUNCTION reject_report_artifact_file_mutation();
CREATE TRIGGER trg_stored_object_deletion_receipt_guard BEFORE DELETE OR UPDATE ON stored_object_deletions FOR EACH ROW EXECUTE FUNCTION guard_stored_object_deletion_receipt();
CREATE TRIGGER trip_evidence_manifest_entries_immutable BEFORE INSERT OR DELETE OR UPDATE ON trip_evidence_manifest_entries FOR EACH ROW EXECUTE FUNCTION reject_trip_manifest_entry_mutation();
CREATE TRIGGER trg_trip_evidence_adjudication_immutable BEFORE UPDATE ON trip_sessions FOR EACH ROW EXECUTE FUNCTION reject_trip_evidence_adjudication_mutation();
CREATE TRIGGER trip_evidence_manifest_guard BEFORE UPDATE ON trip_sessions FOR EACH ROW EXECUTE FUNCTION guard_trip_evidence_manifest();
CREATE TRIGGER a_vehicle_evidence_documents_parent_retention BEFORE INSERT OR UPDATE ON vehicle_evidence_documents FOR EACH ROW EXECUTE FUNCTION guard_kyc_document_retention('vehicle_evidence_submissions');
ALTER TABLE vehicle_evidence_documents ENABLE ALWAYS TRIGGER a_vehicle_evidence_documents_parent_retention;
CREATE TRIGGER trg_vehicle_evidence_documents_deletion_fence BEFORE INSERT OR UPDATE OF stored_file_id ON vehicle_evidence_documents FOR EACH ROW EXECUTE FUNCTION reject_reference_to_deleting_stored_object();
CREATE TRIGGER vehicle_evidence_documents_immutable BEFORE UPDATE ON vehicle_evidence_documents FOR EACH ROW EXECUTE FUNCTION reject_vehicle_evidence_document_update();
CREATE TRIGGER vehicle_review_decisions_immutable BEFORE DELETE OR UPDATE ON vehicle_evidence_review_decisions FOR EACH ROW EXECUTE FUNCTION reject_vehicle_review_decision_mutation();
CREATE TRIGGER a_vehicle_evidence_submissions_payload_retention BEFORE DELETE OR UPDATE ON vehicle_evidence_submissions FOR EACH ROW EXECUTE FUNCTION guard_kyc_payload_retention('vehicle_evidence_documents', 'vehicle_evidence_submission', 'plate_number_snapshot,plate_number_normalized_snapshot,plate_country_code_snapshot,vehicle_type_snapshot,make_snapshot,model_snapshot,year_snapshot,color_snapshot,purged_at');
ALTER TABLE vehicle_evidence_submissions ENABLE ALWAYS TRIGGER a_vehicle_evidence_submissions_payload_retention;
CREATE TRIGGER vehicle_evidence_snapshots_immutable BEFORE UPDATE ON vehicle_evidence_submissions FOR EACH ROW EXECUTE FUNCTION reject_vehicle_evidence_snapshot_mutation();
