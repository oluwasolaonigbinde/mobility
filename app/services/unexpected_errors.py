"""Report a caught background-job error in full unless it is a normal outcome.

Money jobs catch errors so that one bad record cannot stop the rest. Without a
report, only the error's class name survives. `report_unexpected` logs the stack
trace and sends the error to Sentry, except for outcomes that are part of normal
operation and already recorded on the payment or payout.
"""

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar

from app.adapters.disbursement.provider import DisbursementUnavailableError
from app.adapters.payments.paystack import PaystackError
from app.core.errors import LOCK_NOT_AVAILABLE, AppError
from app.core.observability import capture_exception
from app.db.integrity import database_sqlstate

logger = logging.getLogger(__name__)

_PROVIDER_ANSWERS = (PaystackError, DisbursementUnavailableError)
# No payout provider is configured or it is switched off: a setting, not a fault.
_PROVIDER_UNAVAILABLE = "DISBURSEMENT_PROVIDER_UNAVAILABLE"
# Stored records disagree with each other or with what the provider verified:
# a frozen payout instruction, a payment's sending record, the ledger, a
# receipt or a checkout. Never a business refusal.
_INTEGRITY_FAILURES = frozenset(
    {
        "PAYOUT_INSTRUCTION_CHANGED",
        "PAYOUT_BATCH_CHANGED",
        "PAYOUT_SUBMISSION_INTENT_CONFLICT",
        "PAYOUT_BATCH_AUTOMATIC_AUTHORITY_INVALID",
        "PAYOUT_PROVIDER_EVIDENCE_MISMATCH",
        "PAYOUT_PROVIDER_EVENT_REPLAY_CONFLICT",
        "PAYOUT_PROVIDER_OUTCOME_INVALID",
        "GATEWAY_CONFIRMATION_CONFLICT",
        "PAYMENT_CHECKOUT_BINDING_MISMATCH",
        "RECEIPT_IDENTITY_CONFLICT",
    }
)

_reported: ContextVar[list[Exception] | None] = ContextVar("reported_errors", default=None)


@contextmanager
def one_report_per_error() -> Iterator[None]:
    """One attempt at a piece of work: a sweep reports what the job it calls
    did not, without reporting the job's own errors a second time."""
    token = _reported.set([])
    try:
        yield
    finally:
        _reported.reset(token)


def is_expected_outcome(exc: Exception, *, expected_codes: frozenset[str] | None = None) -> bool:
    """Lock contention, a provider answer, or a business refusal whose code is kept.

    By default any `AppError` below 500 is a business refusal. A site that keeps
    only the class name passes `expected_codes`, and then only those codes are.
    """
    if database_sqlstate(exc) == LOCK_NOT_AVAILABLE:
        return True
    if isinstance(exc, _PROVIDER_ANSWERS):
        return True
    if not isinstance(exc, AppError):
        return False
    if isinstance(exc.__cause__, _PROVIDER_ANSWERS) or exc.code == _PROVIDER_UNAVAILABLE:
        return True
    if exc.code in _INTEGRITY_FAILURES:
        return False
    if expected_codes is not None:
        return exc.code in expected_codes
    return exc.status_code < 500


def report_unexpected(exc: Exception, *, expected_codes: frozenset[str] | None = None) -> None:
    """Never raises: reporting must not change what the job does next.

    An `AppError` that wraps another error is reported as that error, so the
    stack trace reaches the code that failed and not only the wrapper. Inside
    `one_report_per_error()` an error already reported is not reported again.
    """
    try:
        seen = _reported.get()
        if seen is not None:
            if any(exc is earlier for earlier in seen):
                return
            seen.append(exc)
        if not is_expected_outcome(exc, expected_codes=expected_codes):
            cause = exc.__cause__ if isinstance(exc, AppError) else None
            capture_exception(cause if isinstance(cause, Exception) else exc)
    # pattern-ok: silent-broad-except: the error tracker itself is what failed
    except Exception:
        logger.warning("event=error_report_unavailable")
