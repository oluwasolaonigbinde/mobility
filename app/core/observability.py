import ipaddress
import json
import logging
import re
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime
from uuid import UUID

import sentry_sdk
from httpx import URL
from sqlalchemy.exc import DBAPIError

from app.core.config import Settings
from app.core.middleware import get_request_id, is_scan_request
from app.db.integrity import database_sqlstate

_REDACTED = "[REDACTED]"
_APPLICATION_LINK = re.compile(r"https?://[^\s<>\"']*#application_access_token=[^\s<>\"']*")
_ONBOARDING_CAPABILITY = re.compile(
    r"(?<![\w-])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.[A-Za-z0-9_-]{43}(?![\w-])"
)
_CANONICAL_UUID_TOKEN = re.compile(
    r"(?<![\w-])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![\w-])"
)
_CAMEL_CASE_BOUNDARY = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")
_ALWAYS_SENSITIVE_KEY = re.compile(
    r"(?i)^(authorization|cookie|token|password|secret|api[_-]?key|nin|bvn|"
    r"kyc|fraud(?:[_-]?evidence)?|evidence|bank(?:[_-]?account)?|lat(?:itude)?|"
    r"lon(?:gitude)?|gps|coord(?:inate)?s?|(?:private|signed|presigned|download|"
    r"storage|object)[_-]?url|url)$"
)
_MAX_ASSIGNMENTS = 1024
_MAX_SERIALIZED_DEPTH = _MAX_ASSIGNMENTS
_MAX_SERIALIZED_STRUCTURES = _MAX_ASSIGNMENTS * 4
_MAX_STRUCTURED_DEPTH = 128
_MAX_STRUCTURED_NODES = 4096
_QUOTE_ENDS = {"'": "'", '"': '"', "‘": "’", "“": "”"}
_QUOTE_SYMBOLS = frozenset((*_QUOTE_ENDS, *_QUOTE_ENDS.values()))
_QUOTED_KEY_CANDIDATE = re.compile(
    r"(?i)(?P<opening>['\"‘’“”])(?P<key>\.*[a-z][a-z0-9_.-]*+)"
    r"(?P<closing>['\"‘’“”])(?=\s*[=:：＝])"
)
_ASSIGNMENT_BOUNDARY = re.compile(
    r'(?:"\.*[A-Za-z][A-Za-z0-9_.-]*"|'
    r"'\.*[A-Za-z][A-Za-z0-9_.-]*'|"
    r"‘\.*[A-Za-z][A-Za-z0-9_.-]*’|“\.*[A-Za-z][A-Za-z0-9_.-]*”|"
    r"\.*[a-z][A-Za-z0-9_.-]*)\s*[=:：＝]"
)
_ASSIGNMENT = re.compile(
    r"(?i)(?:(?P<ascii_quote>['\"])(?P<ascii_key>\.*[a-z][a-z0-9_.-]*+)"
    r"(?P=ascii_quote)|‘(?P<smart_single_key>\.*[a-z][a-z0-9_.-]*+)’|"
    r"“(?P<smart_double_key>\.*[a-z][a-z0-9_.-]*+)”|"
    r"(?<![a-z0-9_.-])(?P<unquoted_key>\.*[a-z][a-z0-9_.-]*+))"
    r"(?P<separator>\s*[=:：＝]\s*)"
)
_EMAIL_VALUE = re.compile(
    r"(?i)(?<![a-z0-9.!#$%&'*+/?^_`{|}~-])"
    r"[a-z0-9.!#$%&'*+/?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    r"(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?![a-z0-9-])"
)
_PHONE_NUMBER_PATTERN = (
    r"(?:\+\d(?:[\s().-]*\d){7,14}|"
    r"0(?=\d{0,13}[\s().-]+\d)\d(?:[\s().-]*\d){8,13}|"
    r"\(\d{2,4}\)(?:[\s.-]*\d){6,12})"
)
_PHONE_VALUE = re.compile(_PHONE_NUMBER_PATTERN)
_IPV4_VALUE = re.compile(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])")
_IPV6_VALUE = re.compile(r"(?i)(?<![0-9a-f:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![0-9a-f:])")
_PERSON_CONTEXT_PARTS = frozenset(
    {
        "actor",
        "applicant",
        "approver",
        "contact",
        "consumer",
        "customer",
        "driver",
        "owner",
        "person",
        "personal",
        "recipient",
        "reviewer",
        "sender",
        "user",
    }
)
_BUSINESS_CONTEXT_PARTS = frozenset(
    {
        "business",
        "campaign",
        "company",
        "entity",
        "organization",
        "partner",
        "vendor",
    }
)
_CREDENTIAL_KEY_PARTS = frozenset({"authorization", "cookie", "password", "secret", "token"})
_IDENTITY_KEY_PARTS = frozenset({"bvn", "nin", "passport"})
_SAFE_BANK_ACCOUNT_DIAGNOSTIC_KEYS = frozenset(
    {
        "bank_account_match_confirmed",
        "bank_account_version",
        "bank_account_version_id",
    }
)
_SAFE_BANK_ACCOUNT_DOTTED_PATHS = frozenset(
    {
        ("bank_account", "match_confirmed"),
        ("bank_account", "version"),
        ("bank_account", "version_id"),
    }
)
_PERSON_NAME_KEYS = frozenset(
    {
        "first_name",
        "given_name",
        "last_name",
        "maiden_name",
        "middle_name",
        "preferred_name",
        "surname",
    }
)
_POSTAL_ADDRESS_SUFFIXES = (
    "_address",
    "_address_line",
    "_address_line_1",
    "_address_line_2",
    "_building_number",
    "_house_number",
    "_postal_code",
    "_postcode",
    "_street",
    "_street_address",
    "_street_name",
    "_zip",
    "_zip_code",
    "_zipcode",
)
_RAW_IP_KEYS = frozenset(
    {
        "client_ip",
        "forwarded_for",
        "ip",
        "ip_address",
        "originating_ip",
        "raw_ip",
        "remote_addr",
        "remote_address",
        "remote_ip",
        "source_ip",
        "x_forwarded_for",
        "x_real_ip",
    }
)
_POSTAL_ADDRESS_KEYS = frozenset(
    {
        "address",
        "address_line",
        "address_line_1",
        "address_line_2",
        "building_number",
        "home_address",
        "house_number",
        "line1",
        "line2",
        "line_1",
        "line_2",
        "mailing_address",
        "physical_address",
        "postal_address",
        "postal_code",
        "postcode",
        "residential_address",
        "street",
        "street_address",
        "street_name",
        "zip",
        "zip_code",
        "zipcode",
    }
)
_PERSON_ADDRESS_KEYS = frozenset(
    {
        "contact_address",
        "home_address",
        "mailing_address",
        "personal_address",
        "physical_address",
        "residential_address",
    }
)


def _normalize_key(key: object) -> str:
    words = _CAMEL_CASE_BOUNDARY.sub("_", str(key))
    return re.sub(r"[^a-z0-9]+", "_", words.lower()).strip("_")


def _normalized_parts(value: object) -> set[str]:
    parts = {part for part in _normalize_key(value).split("_") if part}
    parts.update(part[:-1] for part in tuple(parts) if part.endswith("s"))
    return parts


def _normalized_tokens(value: object) -> tuple[str, ...]:
    return tuple(part for part in _normalize_key(value).split("_") if part)


def _semantic_kind(value: object) -> str | None:
    for token in reversed(_normalized_tokens(value)):
        candidates = {token}
        if token.endswith("s") and not token.endswith("ss"):
            candidates.add(token[:-1])
        if candidates & _PERSON_CONTEXT_PARTS:
            return "person"
        if candidates & _BUSINESS_CONTEXT_PARTS:
            return "business"
    return None


def _nearest_context_kind(contexts: tuple[str, ...]) -> str | None:
    for context in reversed(contexts):
        if kind := _semantic_kind(context):
            return kind
    return None


def _has_sensitive_key_family(normalized: str) -> bool:
    tokens = _normalized_tokens(normalized)
    token_set = set(tokens)
    return bool(
        normalized in {"bank_check_receipt", "account_number", "account_name", "bank_code"}
        or token_set & _CREDENTIAL_KEY_PARTS
        or token_set & _IDENTITY_KEY_PARTS
        or {"api", "key"} <= token_set
        or (
            {"bank", "account"} <= token_set
            and normalized not in _SAFE_BANK_ACCOUNT_DIAGNOSTIC_KEYS
        )
        or (
            len(tokens) >= 3
            and any(
                tokens[index : index + 3] == ("date", "of", "birth")
                for index in range(len(tokens) - 2)
            )
        )
    )


def _is_sensitive_key(key: object, contexts: tuple[str, ...] = ()) -> bool:  # noqa: C901
    normalized = _normalize_key(key)
    if _ALWAYS_SENSITIVE_KEY.fullmatch(normalized):
        return True
    if normalized.startswith("masked_"):
        return False
    if _has_sensitive_key_family(normalized):
        return True
    if normalized.endswith(("_digest", "_fingerprint", "_hash")):
        return False

    if normalized in _RAW_IP_KEYS:
        return True
    if normalized in {"user_name", "username"}:
        return True
    if normalized == "email" or normalized.endswith(("_email", "_email_address")):
        return True
    if normalized in {
        "cell_phone",
        "cellphone",
        "mobile",
        "mobile_number",
        "phone",
        "phone_number",
        "telephone",
        "telephone_number",
    } or normalized.endswith(("_mobile", "_phone", "_phone_number", "_telephone")):
        return True

    nearest_context = _nearest_context_kind(contexts)
    key_context = _semantic_kind(normalized)
    person_qualified = key_context == "person"
    business_qualified = key_context == "business"

    if normalized in _PERSON_NAME_KEYS:
        return True
    if normalized == "full_name":
        return nearest_context != "business"
    if normalized == "name":
        return nearest_context == "person"
    if normalized.endswith("_name"):
        if person_qualified:
            return True
        if business_qualified:
            return False
        return nearest_context == "person"

    is_postal_address = normalized in _POSTAL_ADDRESS_KEYS or normalized.endswith(
        _POSTAL_ADDRESS_SUFFIXES
    )
    if normalized in _PERSON_ADDRESS_KEYS or (is_postal_address and person_qualified):
        return True
    if is_postal_address:
        if business_qualified:
            return False
        return nearest_context != "business"
    return normalized in {"contact", "contact_details", "person"}


def _is_recursive_pii_container(key: object, value: object) -> bool:
    if not isinstance(value, (dict, list, tuple)):
        return False
    parts = _normalized_parts(key)
    return bool(parts & (_PERSON_CONTEXT_PARTS | {"address"}))


def _quoted_value_end(message: str, start: int) -> int:
    quote = _QUOTE_ENDS[message[start]]
    index = start + 1
    while index < len(message):
        if message[index] == "\\":
            index += 2
            continue
        if message[index] == quote:
            return index + 1
        index += 1
    return len(message)


def _is_escaped_character(message: str, index: int) -> bool:
    backslashes = 0
    index -= 1
    while index >= 0 and message[index] == "\\":
        backslashes += 1
        index -= 1
    return backslashes % 2 == 1


def _balanced_value_ends(message: str) -> tuple[dict[int, int], int | None]:  # noqa: C901
    closing = {"(": ")", "[": "]", "{": "}"}
    stack: list[tuple[str, int, bool]] = []
    ends: dict[int, int] = {}
    quote: str | None = None
    quote_start: int | None = None
    structures_seen = 0
    assignment_structures = 0
    index = 0
    while index < len(message):
        character = message[index]
        if quote is not None:
            if character == "\\":
                index += 2
                continue
            if character == quote:
                quote = None
                quote_start = None
        elif character in _QUOTE_SYMBOLS:
            quoted_key = _QUOTED_KEY_CANDIDATE.match(message, index)
            if quoted_key is not None and quoted_key.group("closing") != _QUOTE_ENDS.get(character):
                return ends, index
            if character in _QUOTE_ENDS:
                ordinary_apostrophe = (
                    character == "'"
                    and index > 0
                    and index + 1 < len(message)
                    and message[index - 1].isalnum()
                    and message[index + 1].isalnum()
                )
                if not ordinary_apostrophe and not _is_escaped_character(message, index):
                    quote = _QUOTE_ENDS[character]
                    quote_start = index
        elif character in closing:
            structures_seen += 1
            previous = index - 1
            while previous >= 0 and message[previous].isspace():
                previous -= 1
            follows_assignment = previous >= 0 and message[previous] in ":=：＝"
            if follows_assignment:
                assignment_structures += 1
            if (
                len(stack) >= _MAX_SERIALIZED_DEPTH
                or structures_seen > _MAX_SERIALIZED_STRUCTURES
                or assignment_structures > _MAX_ASSIGNMENTS
            ):
                return ends, stack[0][1] if stack else index
            stack.append((character, index, follows_assignment))
        elif character in closing.values():
            if not stack or closing[stack[-1][0]] != character:
                return ends, stack[0][1] if stack else index
            _opening, start, follows_assignment = stack.pop()
            if follows_assignment:
                ends[start] = index + 1
        index += 1
    if quote_start is not None:
        return ends, quote_start
    if stack:
        if message[stack[-1][1] + 1 :] == _REDACTED:
            return ends, None
        return ends, stack[0][1]
    return ends, None


def _assignment_value_end(  # noqa: C901
    message: str,
    start: int,
    balanced_ends: dict[int, int],
) -> int:
    if start >= len(message):
        return start
    if message[start] in _QUOTE_ENDS:
        return _quoted_value_end(message, start)
    if message[start] in "([{":
        return balanced_ends.get(start, len(message))

    closing = {"(": ")", "[": "]", "{": "}"}
    stack: list[str] = []
    quote: str | None = None
    index = start
    while index < len(message):
        character = message[index]
        if quote is not None:
            if character == "\\":
                index += 2
                continue
            if character == quote:
                quote = None
            index += 1
            continue
        if character in _QUOTE_ENDS:
            quote = _QUOTE_ENDS[character]
            index += 1
            continue
        if character in closing:
            stack.append(character)
            index += 1
            continue
        if character in closing.values():
            if not stack:
                return index
            if closing[stack[-1]] != character:
                return len(message)
            stack.pop()
            index += 1
            continue
        if stack:
            index += 1
            continue
        if character in ",;":
            next_index = index + 1
            while next_index < len(message) and message[next_index].isspace():
                next_index += 1
            if next_index == len(message) or message[next_index] in "}]":
                return index
            if _ASSIGNMENT_BOUNDARY.match(message, next_index):
                return index
        elif character.isspace():
            next_index = index + 1
            while next_index < len(message) and message[next_index].isspace():
                next_index += 1
            previous_index = index - 1
            while previous_index >= start and message[previous_index].isspace():
                previous_index -= 1
            if (
                previous_index < start or message[previous_index] not in ",;"
            ) and _ASSIGNMENT_BOUNDARY.match(message, next_index):
                return index
            index = next_index
            continue
        index += 1
    return len(message)


def _assignment_key_span(match: re.Match[str]) -> tuple[int, int]:
    for group in ("ascii_key", "smart_single_key", "smart_double_key", "unquoted_key"):
        start = match.start(group)
        if start != -1:
            return start, match.end(group)
    raise AssertionError("assignment matched without a key")


def _normalized_key_path(message: str, start: int, end: int) -> tuple[str, ...] | None:
    parts: list[str] = []
    part_start = start
    for index in range(start, end + 1):
        if index != end and message[index] != ".":
            continue
        if len(parts) == _MAX_SERIALIZED_DEPTH or part_start == index:
            return None
        parts.append(_normalize_key(message[part_start:index]))
        part_start = index + 1
    return tuple(parts)


def _is_sensitive_serialized_key(
    key_path: tuple[str, ...],
    contexts: tuple[str, ...],
) -> bool:
    canonical_key = "_".join(key_path)
    if key_path in _SAFE_BANK_ACCOUNT_DOTTED_PATHS:
        return False
    if len(key_path) > 1 and canonical_key in _SAFE_BANK_ACCOUNT_DIAGNOSTIC_KEYS:
        return True
    if _has_sensitive_key_family(canonical_key):
        return True
    return _is_sensitive_key(key_path[-1], contexts)


def _redact_serialized_assignments(message: str) -> str:  # noqa: C901
    balanced_ends, malformed_at = _balanced_value_ends(message)
    skip_until = 0
    remaining = _MAX_ASSIGNMENTS
    replacements: list[tuple[int, int, str]] = []
    container_contexts: list[tuple[int, tuple[str, ...]]] = []

    scan_end = malformed_at if malformed_at is not None else len(message)
    for match in _ASSIGNMENT.finditer(message, 0, scan_end):
        if match.start() < skip_until:
            continue
        if remaining == 0:
            replacements.append((match.start(), len(message), _REDACTED))
            break
        container_contexts = [
            container for container in container_contexts if match.start() < container[0]
        ]
        key_start, key_end = _assignment_key_span(match)
        key_path = _normalized_key_path(message, key_start, key_end)
        if key_path is None:
            replacements.append((match.start(), len(message), _REDACTED))
            break
        remaining -= 1
        inherited_contexts = (
            *(part for _end, path in container_contexts for part in path),
            *key_path[:-1],
        )
        value_start = match.end()
        if _is_sensitive_serialized_key(key_path, inherited_contexts):
            value_end = _assignment_value_end(message, value_start, balanced_ends)
            replacements.append((value_start, value_end, _REDACTED))
            skip_until = max(value_end, value_start + 1)
            continue

        if value_start < len(message) and message[value_start] in "([{":
            container_contexts.append((balanced_ends.get(value_start, len(message)), key_path))

    if malformed_at is not None:
        while replacements and replacements[-1][0] >= malformed_at:
            replacements.pop()
        if replacements and replacements[-1][1] > malformed_at:
            start, _end, replacement = replacements[-1]
            replacements[-1] = (start, len(message), replacement)
        else:
            replacements.append((malformed_at, len(message), _REDACTED))

    if not replacements:
        return message
    parts: list[str] = []
    copied_until = 0
    for start, end, replacement in replacements:
        parts.append(message[copied_until:start])
        parts.append(replacement)
        copied_until = end
    parts.append(message[copied_until:])
    return "".join(parts)


def _redact_ip_value(match: re.Match[str]) -> str:
    try:
        ipaddress.ip_address(match.group(0))
    except ValueError:
        return match.group(0)
    return _REDACTED


def _redact_phone_values(message: str) -> str:
    # UUID digit runs are identifiers; scan the surrounding spans separately
    # so an adjacent phone cannot consume a UUID or escape redaction.
    parts: list[str] = []
    copied_until = 0
    for token in _CANONICAL_UUID_TOKEN.finditer(message):
        parts.append(_PHONE_VALUE.sub(_REDACTED, message[copied_until : token.start()]))
        parts.append(token.group(0))
        copied_until = token.end()
    parts.append(_PHONE_VALUE.sub(_REDACTED, message[copied_until:]))
    return "".join(parts)


def redact_log_message(message: str) -> str:
    redacted = _APPLICATION_LINK.sub(_REDACTED, message)
    redacted = _ONBOARDING_CAPABILITY.sub(_REDACTED, redacted)
    redacted = _EMAIL_VALUE.sub(_REDACTED, redacted)
    redacted = _redact_phone_values(redacted)
    redacted = _IPV4_VALUE.sub(_redact_ip_value, redacted)
    redacted = _IPV6_VALUE.sub(_redact_ip_value, redacted)
    return _redact_serialized_assignments(redacted)


_SAFE_DIAGNOSTIC_FIELDS = frozenset(
    {
        "event",
        "error_code",
        "event_id",
        "job_id",
        "job_name",
        "job_run_id",
        "reason",
        "count",
        "counts",
        "duration_seconds",
        "attempt_number",
    }
)
# Record ids on job log lines. Only a UUID is written, so a name or phone
# number put in one of these fields by mistake never reaches the log.
_UUID_LOG_FIELDS = frozenset({"campaign_id", "intent_id", "line_id", "notification_id"})
_SCAN_LOG_PATH = re.compile(r"/(?:q|api/v1/qr)/")
_LOG_URL = re.compile(r"https?://[^\s<>\"']+")
_job_id: ContextVar[str | None] = ContextVar("observability_job_id", default=None)
# A list, not an int, so tasks a job starts add to the job's own count.
_reported_errors: ContextVar[list[int] | None] = ContextVar(
    "observability_reported_errors", default=None
)


async def begin_job_logging(ctx: dict) -> None:
    _job_id.set(str(ctx["job_id"])[:128])


async def end_job_logging(ctx: dict) -> None:
    _job_id.set(None)


def exception_diagnostic(exc: BaseException) -> dict:
    """Never inspect values, source lines, local variables or exception messages."""
    frames = []
    current = exc.__traceback__
    while current is not None:
        frames.append(
            {
                "module": re.sub(
                    r"[^a-zA-Z0-9_.]", "_", current.tb_frame.f_globals.get("__name__", "")
                )[:120],
                "function": re.sub(r"[^a-zA-Z0-9_<>]", "_", current.tb_frame.f_code.co_name)[:120],
                "line": current.tb_lineno,
            }
        )
        if len(frames) > 16:
            # Retain the application caller as well as the deepest driver frames.
            frames.pop(8)
        current = current.tb_next
    diagnostic: dict = {
        "type": re.sub(r"[^a-zA-Z0-9_]", "_", type(exc).__name__)[:120],
        "frames": frames,
    }
    if isinstance(exc, DBAPIError):
        if type(exc.connection_invalidated) is bool:
            diagnostic["connection_invalidated"] = exc.connection_invalidated
    code = database_sqlstate(exc)
    if code is not None:
        diagnostic["sqlstate"] = code
    return diagnostic


def _safe_log_value(value, depth=0):
    if depth >= 12:
        return _REDACTED
    if isinstance(value, str):
        return _LOG_URL.sub(_REDACTED, value)[:4096]
    if value is None or isinstance(value, (int, float, bool)):
        return value
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, dict):
        return {
            key: _safe_log_value(item, depth + 1)
            for key, item in list(value.items())[:64]
            if isinstance(key, str)
        }
    if isinstance(value, (tuple, list)):
        return tuple(_safe_log_value(item, depth + 1) for item in value[:64])
    return _REDACTED


def _uuid_log_value(value) -> str | None:
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, str) and len(value) == 36:
        try:
            return str(UUID(value))
        except ValueError:
            return None
    return None


def _has_scan_log_value(value) -> bool:
    pending = [value]
    visited = 0
    while pending and visited < 256:
        value = pending.pop()
        visited += 1
        if isinstance(value, str) and _SCAN_LOG_PATH.search(value):
            return True
        if isinstance(value, URL) and _SCAN_LOG_PATH.search(value.path):
            return True
        if isinstance(value, (tuple, list)):
            pending.extend(value[:64])
        elif isinstance(value, dict):
            pending.extend(list(value.values())[:64])
    return bool(pending)


class SafeLogFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return not (
            is_scan_request()
            or (record.exc_info and getattr(record.exc_info[1], "_cardvert_scan_request", False))
            or _has_scan_log_value((record.msg, record.args))
        )


class JsonLogFormatter(logging.Formatter):
    def __init__(self, *, service: str, release_revision: str) -> None:
        super().__init__()
        self.service = service
        self.release_revision = release_revision

    def format(self, record: logging.LogRecord) -> str:
        # Logging integrations may interpolate str(exc) before reaching us.
        # Exception diagnostics therefore never retain their message channel.
        safe_message = (
            "event=exception"
            if record.exc_info
            else _safe_log_value(scrub_observability_value(record.msg))
        )
        safe_arguments = (
            () if record.exc_info else _safe_log_value(scrub_observability_value(record.args))
        )
        try:
            message = str(safe_message) % safe_arguments if safe_arguments else str(safe_message)
        except (TypeError, ValueError):
            message = f"{redact_log_message(str(safe_message))} [REDACTED_ARGUMENTS]"
        escaped = record.exc_info[1] if record.exc_info else None
        payload = {
            "timestamp": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
            "level": record.levelname.lower(),
            "service": self.service,
            "release_revision": self.release_revision,
            "logger": record.name,
            "request_id": _safe_log_value(
                scrub_observability_value(
                    get_request_id()
                    or getattr(record, "diagnostic_request_id", None)
                    or getattr(escaped, "_cardvert_request_id", None)
                )
            ),
            "message": redact_log_message(message),
        }
        if _job_id.get() is not None:
            payload["job_id"] = _safe_log_value(scrub_observability_value(_job_id.get()))
        for name in _SAFE_DIAGNOSTIC_FIELDS:
            if name in record.__dict__:
                payload[name] = _safe_log_value(scrub_observability_value(record.__dict__[name]))
        for name in _UUID_LOG_FIELDS:
            if (record_id := _uuid_log_value(record.__dict__.get(name))) is not None:
                payload[name] = record_id
        if record.exc_info and record.exc_info[1] is not None:
            payload["exception"] = exception_diagnostic(record.exc_info[1])
        return json.dumps(payload, sort_keys=True, separators=(",", ":"))


class SafeTextLogFormatter(JsonLogFormatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = json.loads(super().format(record))
        return " ".join(
            f"{key}={json.dumps(value, separators=(',', ':'))}" for key, value in payload.items()
        )


def configure_logging(settings: Settings, *, service: str) -> None:
    root = logging.getLogger()
    root.setLevel(settings.log_level.upper())
    handler = next((item for item in root.handlers if getattr(item, "_cardvert_json", False)), None)
    if handler is None:
        handler = logging.StreamHandler()
    handler._cardvert_json = True  # type: ignore[attr-defined]
    formatter = JsonLogFormatter if settings.log_format == "json" else SafeTextLogFormatter
    handler.setFormatter(formatter(service=service, release_revision=settings.release_revision))
    handler.filters.clear()
    handler.addFilter(SafeLogFilter())
    root.handlers.clear()
    root.addHandler(handler)
    # Uvicorn and arq otherwise retain their own raw traceback formatters.
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access", "arq", "arq.worker"):
        logger = logging.getLogger(name)
        logger.handlers.clear()
        logger.propagate = True
        logger.disabled = False


def scrub_observability_value(  # noqa: C901
    value,
    *,
    semantic_context: object | None = None,
    _contexts: tuple[str, ...] = (),
):
    if semantic_context is not None:
        _contexts = (*_contexts, _normalize_key(semantic_context))
    root: dict[str, object] = {}
    active_containers: set[int] = set()
    visited_nodes = 0
    stack: list[tuple] = [("visit", value, _contexts, 0, root, "value")]

    while stack:
        task = stack.pop()
        if task[0] == "exit":
            _kind, source_id, parent, slot, make_tuple = task
            active_containers.remove(source_id)
            if make_tuple:
                parent[slot] = tuple(parent[slot])
            continue

        _kind, source, contexts, depth, parent, slot = task
        if isinstance(source, str):
            parent[slot] = redact_log_message(source)
            continue
        if not isinstance(source, (dict, list, tuple)):
            parent[slot] = source
            continue

        source_id = id(source)
        visited_nodes += 1
        if (
            source_id in active_containers
            or depth >= _MAX_STRUCTURED_DEPTH
            or visited_nodes > _MAX_STRUCTURED_NODES
        ):
            parent[slot] = _REDACTED
            continue

        active_containers.add(source_id)
        if isinstance(source, dict):
            scrubbed: dict = {key: None for key in source}
            parent[slot] = scrubbed
            stack.append(("exit", source_id, parent, slot, None))
            for key, item in reversed(tuple(source.items())):
                normalized_key = _normalize_key(key)
                child_contexts = (*contexts, normalized_key)
                if _is_recursive_pii_container(key, item):
                    stack.append(("visit", item, child_contexts, depth + 1, scrubbed, key))
                elif _is_sensitive_key(key, contexts):
                    scrubbed[key] = _REDACTED
                else:
                    stack.append(("visit", item, child_contexts, depth + 1, scrubbed, key))
            continue

        scrubbed_items = [None] * len(source)
        parent[slot] = scrubbed_items
        stack.append(("exit", source_id, parent, slot, isinstance(source, tuple)))
        for index in range(len(source) - 1, -1, -1):
            stack.append(("visit", source[index], contexts, depth + 1, scrubbed_items, index))

    return root["value"]


_CORRELATION_FIELDS = frozenset(
    {"request_id", "release_revision", "job_id", "event_id", "job_run_id"}
)


def _safe_correlation(values):
    if not isinstance(values, dict):
        return {}
    return {
        key: _safe_log_value(scrub_observability_value(value))
        for key, value in values.items()
        if key in _CORRELATION_FIELDS and isinstance(value, (str, UUID))
    }


def _before_breadcrumb(breadcrumb, _hint):
    if is_scan_request() or _has_scan_log_value(breadcrumb):
        return None
    # A logging integration can copy exception text into formatted breadcrumb
    # messages/parameters before its handler reaches our safe formatter.
    safe = {"message": "event=breadcrumb", "data": _safe_correlation(breadcrumb.get("data", {}))}
    if breadcrumb.get("level") in {"debug", "info", "warning", "error", "fatal", "critical"}:
        safe["level"] = breadcrumb["level"]
    return safe


def _before_send(event, _hint):
    if is_scan_request() or (
        _hint
        and _hint.get("exc_info")
        and getattr(_hint["exc_info"][1], "_cardvert_scan_request", False)
    ):
        return None
    if _has_scan_log_value(event.get("request", {})):
        return None
    diagnostic_event = bool(event.get("exception") or event.get("logentry") or event.get("message"))
    event.pop("logentry", None)
    event.pop("message", None)
    # Only the bounded exception frames below are retained as stack evidence.
    event.pop("stacktrace", None)
    event.pop("threads", None)
    if diagnostic_event:
        event["extra"] = _safe_correlation(event.get("extra", {}))
        escaped = _hint["exc_info"][1] if _hint and _hint.get("exc_info") else None
        request_id = get_request_id() or getattr(escaped, "_cardvert_request_id", None)
        if request_id:
            event["extra"].update(_safe_correlation({"request_id": request_id}))
        if _job_id.get():
            event["extra"].update(_safe_correlation({"job_id": _job_id.get()}))
    if "breadcrumbs" in event:
        event["breadcrumbs"]["values"] = [
            safe
            for item in event["breadcrumbs"].get("values", [])
            if (safe := _before_breadcrumb(item, None)) is not None
        ]
    # SDK frames may contain source context even when locals are disabled.
    for exception in event.get("exception", {}).get("values", []):
        stack = exception.get("stacktrace", {})
        frames = [
            {key: frame[key] for key in ("module", "function", "lineno") if key in frame}
            for frame in stack.get("frames", [])[-16:]
        ]
        exception_type = exception.get("type", "Exception")
        exception.clear()
        exception.update(type=exception_type, value=_REDACTED, stacktrace={"frames": frames})
    return scrub_observability_value(event)


def init_error_tracking(settings: Settings) -> None:
    dsn = settings.sentry_dsn.strip()
    if not dsn:
        return

    sentry_sdk.init(
        dsn=dsn,
        release=settings.release_revision or None,
        traces_sample_rate=0.0,
        send_default_pii=False,
        include_local_variables=False,
        max_request_body_size="never",
        before_send=_before_send,
        before_breadcrumb=_before_breadcrumb,
    )


@contextmanager
def count_reported_errors() -> Iterator[list[int]]:
    """Count `capture_exception` calls made inside the block, child tasks included."""
    count = [0]
    token = _reported_errors.set(count)
    try:
        yield count
    finally:
        _reported_errors.reset(token)


def capture_exception(exc: Exception, *, request_id: str | None = None) -> None:
    if is_scan_request() or getattr(exc, "_cardvert_scan_request", False):
        return
    if (count := _reported_errors.get()) is not None:
        count[0] += 1
    logging.getLogger(__name__).error(
        "event=exception",
        exc_info=(type(exc), exc, exc.__traceback__),
        extra={"diagnostic_request_id": request_id},
    )
    try:
        sentry_sdk.capture_exception(exc)
    except Exception:
        logging.getLogger(__name__).warning("event=error_tracking_unavailable")
