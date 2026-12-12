"""Report a caught background-job error in full unless it is a normal outcome.

Money jobs catch errors so that one bad record cannot stop the rest. Without a
report, only the error's class name survives. `report_unexpected` logs the stack
trace and sends the error to Sentry, except for outcomes that are part of normal
operation and already recorded on the payment or payout.
"""

import logging

from app.adapters.disbursement.provider import DisbursementUnavailableError
from app.adapters.payments.paystack import PaystackError
from app.core.errors import LOCK_NOT_AVAILABLE, AppError
from app.core.observability import capture_exception
from app.db.integrity import database_sqlstate

logger = logging.getLogger(__name__)

_PROVIDER_ANSWERS = (PaystackError, DisbursementUnavailableError)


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
    if isinstance(exc.__cause__, _PROVIDER_ANSWERS):
        return True
    if expected_codes is not None:
        return exc.code in expected_codes
    return exc.status_code < 500


def report_unexpected(exc: Exception, *, expected_codes: frozenset[str] | None = None) -> None:
    """Never raises: reporting must not change what the job does next."""
    try:
        if not is_expected_outcome(exc, expected_codes=expected_codes):
            capture_exception(exc)
    except Exception:
        logger.warning("event=error_report_unavailable")
