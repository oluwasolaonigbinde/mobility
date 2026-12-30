"""REQ-436 / D243: an applicant's link asks again only for the parts staff marked."""

import asyncio
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from conftest import auth_headers, create_test_user
from database_guards import lift_guards
from fleet_fixtures import PASSWORD, add_fleet, code_of, rows
from sqlalchemy import select
from test_driver_person_payee_onboarding import (
    NIN,
    _application,
    _complete_admin_review,
    _current_submission_id,
    _person_payee_payload,
    _register,
    _seed_clean_kyc_files,
    _send_car,
)

from app.models.kyc import DriverKycDocument, DriverKycSubmission
from app.models.stored_file import StoredFile

DETAILS = "/api/v1/auth/driver-onboarding/person-payee"
CONTINUE = "/api/v1/auth/driver-onboarding/continue"
BOTH = ["driver_license", "driver_photo"]
NOTHING = {"documents": [], "nin": False, "bank": False, "agreement": False}
UNCLEAR = {"status": "rejected", "reason_code": "unreadable_evidence"}
ACCEPTED = {"status": "accepted"}


class Applicant:
    """Someone whose first Details are sent, and who is sent changes to make."""

    def __init__(self, client, maker, settings, *, suffix="one", fleet=None, car=True):
        self.client, self.maker = client, maker
        self.email = f"person-payee-{suffix}@example.com"
        self.token, _ = _register(
            client, maker, settings, suffix=suffix, fleet_code=fleet and fleet.code
        )
        self.files = self.new_files()
        self.first = _person_payee_payload(self.token, self.files, client, bank=fleet is None)
        sent = client.post(DETAILS, json=self.first)
        assert sent.status_code == 201, sent.text
        self.application = _application(maker, email=self.email)
        # Staff see an application once its car is in too.
        if car:
            _send_car(client, maker, application=self.application, token=self.token, suffix=suffix)
        self.admin = create_test_user(
            maker, email=f"reviewer-{suffix}@example.com", password=PASSWORD
        )

    def new_files(self):
        return _seed_clean_kyc_files(self.maker, email=self.email)

    def ask_for(self, reason, **documents):
        """Staff read everything and mark what needs a new copy."""
        _complete_admin_review(
            self.client,
            self.maker,
            admin=self.admin,
            application=self.application,
            files=self.files,
        )
        profile_id = self.application.driver_profile_id
        decided = self.client.post(
            f"/api/v1/admin/drivers/{profile_id}/documents/person-payee-decision",
            headers=auth_headers(self.client, self.admin.email, PASSWORD),
            json={
                "submission_id": _current_submission_id(self.maker, profile_id),
                "client_request_id": str(uuid4()),
                "decision": "rejected",
                "reason_code": reason,
                "document_reviews": documents,
            },
        )
        assert decided.status_code == 200, decided.text

    def asked(self):
        answer = self.client.post(CONTINUE, json={"application_access_token": self.token})
        assert answer.status_code == 200, answer.text
        return answer.json()["details_to_send"]

    def send(self, *, token=None, request_id=None, **parts):
        return self.client.post(
            DETAILS,
            json={
                "application_access_token": token or self.token,
                "client_request_id": str(request_id or uuid4()),
                **{name: str(value) for name, value in parts.items()},
            },
        )

    def versions(self):
        return sorted(rows(self.maker, DriverKycSubmission), key=lambda row: row.version)

    def documents(self, submission_id):
        found = rows(
            self.maker, DriverKycDocument, DriverKycDocument.submission_id == submission_id
        )
        return {row.document_type: row.stored_file_id for row in found}


@pytest.fixture
def applicant(db_client, db_sessionmaker, settings):
    return Applicant(db_client, db_sessionmaker, settings)


def refusal(response):
    return response.status_code, code_of(response)


NEW_FILE = (422, "PERSON_PAYEE_REPLACEMENTS_REQUIRED")
NEW_NIN = (422, "PERSON_PAYEE_NIN_REQUIRED")
NEW_BANK = (422, "PERSON_PAYEE_BANK_DETAILS_REQUIRED")


def test_only_the_photo_is_asked_for_and_the_rest_stays_as_sent(applicant):
    assert applicant.asked() is None
    applicant.ask_for("unreadable_evidence", driver_license=ACCEPTED, driver_photo=UNCLEAR)
    answer = applicant.client.post(CONTINUE, json={"application_access_token": applicant.token})
    assert answer.json()["details_to_send"] == NOTHING | {"documents": ["driver_photo"]}
    # The answer names the part and nothing that was sent.
    for private in (NIN, NIN[-4:], "0123456789", "Person Payee Driver", *applicant.files.values()):
        assert str(private) not in answer.text

    photo = applicant.new_files()["driver_photo"]
    request_id = uuid4()
    sent = applicant.send(request_id=request_id, driver_photo_file_id=photo)
    assert sent.status_code == 201, sent.text
    assert (sent.json()["status"], sent.json()["version"]) == ("pending_review", 2)
    for kept in ("masked_nin", "agreement_version", "agreement_accepted_at"):
        assert sent.json()[kept] is None
    first, second = applicant.versions()
    assert second.bank_account_version_id == first.bank_account_version_id is not None
    assert second.nin_last_four == NIN[-4:]
    assert second.agreement_version == first.agreement_version
    assert second.agreement_accepted_at == first.agreement_accepted_at
    assert applicant.documents(second.id) == applicant.files | {"driver_photo": photo}

    # Sent again, it is the same send; with anything different it is refused.
    again = applicant.send(request_id=request_id, driver_photo_file_id=photo)
    assert again.status_code == 201 and again.json() == sent.json()
    other = applicant.send(
        request_id=request_id, driver_photo_file_id=applicant.new_files()["driver_photo"]
    )
    assert other.status_code == 409
    assert len(applicant.versions()) == 2
    # Staff decide on it as on any other version.
    applicant.files["driver_photo"] = photo
    applicant.ask_for("unreadable_evidence", driver_license=UNCLEAR, driver_photo=ACCEPTED)
    assert applicant.asked()["documents"] == ["driver_license"]


def test_a_whole_form_changes_only_what_was_asked_for(applicant):
    """An app installed before this still sends everything."""
    applicant.ask_for("unreadable_evidence", driver_license=ACCEPTED, driver_photo=UNCLEAR)
    files = applicant.new_files()
    whole = _person_payee_payload(applicant.token, files, applicant.client) | {"nin": "10987654321"}
    sent = applicant.client.post(DETAILS, json=whole)
    assert sent.status_code == 201, sent.text
    again = applicant.client.post(DETAILS, json=whole)
    assert again.status_code == 201 and again.json() == sent.json()
    first, second = applicant.versions()
    assert second.nin_last_four == NIN[-4:]
    assert second.bank_account_version_id == first.bank_account_version_id
    assert second.agreement_accepted_at == first.agreement_accepted_at
    assert applicant.documents(second.id) == applicant.files | {
        "driver_photo": files["driver_photo"]
    }


def test_a_refused_file_cannot_come_back(applicant):
    applicant.ask_for("unreadable_evidence", driver_license=ACCEPTED, driver_photo=UNCLEAR)
    assert refusal(applicant.send()) == NEW_FILE
    assert refusal(applicant.send(driver_photo_file_id=applicant.files["driver_photo"])) == NEW_FILE
    # Neither can the same picture uploaded again.
    copy = applicant.new_files()["driver_photo"]

    async def same_picture():
        async with applicant.maker() as session:
            await lift_guards(session, StoredFile)
            refused = await session.get(StoredFile, applicant.files["driver_photo"])
            (await session.get(StoredFile, copy)).checksum_sha256 = refused.checksum_sha256
            await session.commit()

    asyncio.run(same_picture())
    assert refusal(applicant.send(driver_photo_file_id=copy)) == NEW_FILE
    assert len(applicant.versions()) == 1


def test_a_refused_nin_is_asked_for_alone_and_must_change(applicant):
    applicant.ask_for("identity_mismatch", driver_license=ACCEPTED, driver_photo=ACCEPTED)
    assert applicant.asked() == NOTHING | {"nin": True}
    assert refusal(applicant.send()) == NEW_NIN
    assert refusal(applicant.send(nin=NIN)) == NEW_NIN
    sent = applicant.send(nin="10987654321")
    assert sent.status_code == 201, sent.text
    first, second = applicant.versions()
    assert second.nin_last_four == "4321"
    assert applicant.documents(second.id) == applicant.documents(first.id) == applicant.files


def test_refused_bank_details_are_asked_for_alone_and_must_change(applicant):
    applicant.ask_for("bank_account_mismatch", driver_license=ACCEPTED, driver_photo=ACCEPTED)
    assert applicant.asked() == NOTHING | {"bank": True}
    assert refusal(applicant.send()) == NEW_BANK
    account = {"bank_code": "058", "account_number": "0123456789"}

    def bank(**changes):
        checked = applicant.client.post(
            "/api/v1/auth/driver-onboarding/account-name",
            json={"application_access_token": applicant.token, **account, **changes},
        )
        return {
            **account,
            "account_name": "Person Payee Driver",
            **changes,
            "bank_check_receipt": checked.json()["bank_check_receipt"],
        }

    assert refusal(applicant.send(**bank())) == NEW_BANK
    # A new account is checked exactly as the first one was.
    corrected = bank(account_number="0123456780")
    unchecked = applicant.send(**corrected | {"bank_check_receipt": "made-up"})
    assert unchecked.status_code == 422
    request_id = uuid4()
    sent = applicant.send(request_id=request_id, **corrected)
    assert sent.status_code == 201, sent.text
    again = applicant.send(request_id=request_id, **corrected)
    assert again.status_code == 201 and again.json() == sent.json()
    first, second = applicant.versions()
    assert second.bank_account_version_id != first.bank_account_version_id


def test_a_refusal_that_names_nothing_asks_for_both_files(applicant):
    applicant.ask_for("unreadable_evidence")
    assert applicant.asked() == NOTHING | {"documents": BOTH}
    photo = applicant.new_files()["driver_photo"]
    assert refusal(applicant.send(driver_photo_file_id=photo)) == NEW_FILE
    unchanged = {f"{kind}_file_id": file_id for kind, file_id in applicant.files.items()}
    assert refusal(applicant.send(**unchanged)) == NEW_FILE
    # They aren't told which one was bad, so one new file is enough.
    sent = applicant.send(**unchanged | {"driver_photo_file_id": photo})
    assert sent.status_code == 201, sent.text


def test_details_that_were_removed_are_asked_for_whole(applicant):
    applicant.ask_for("unreadable_evidence", driver_license=ACCEPTED, driver_photo=UNCLEAR)

    async def purge():
        async with applicant.maker() as session:
            await lift_guards(session, DriverKycSubmission)
            row = await session.scalar(select(DriverKycSubmission))
            row.purged_at = datetime.now(UTC)
            row.encrypted_nin = row.encryption_algorithm = None
            row.encryption_key_version = row.nin_last_four = None
            await session.commit()

    asyncio.run(purge())
    assert applicant.asked() | {"agreement": True} == {
        "documents": BOTH,
        "nin": True,
        "bank": True,
        "agreement": True,
    }
    files = applicant.new_files()
    assert refusal(applicant.send(driver_photo_file_id=files["driver_photo"])) == NEW_FILE
    both = {f"{kind}_file_id": file_id for kind, file_id in files.items()}
    assert refusal(applicant.send(**both)) == NEW_NIN
    whole = _person_payee_payload(applicant.token, files, applicant.client)
    sent = applicant.client.post(DETAILS, json=whole)
    assert sent.status_code == 201, sent.text


def test_the_agreement_is_asked_for_again_only_when_it_changed(applicant, monkeypatch):
    applicant.ask_for("unreadable_evidence", driver_license=ACCEPTED, driver_photo=UNCLEAR)
    assert applicant.asked()["agreement"] is False
    monkeypatch.setattr("app.services.driver_agreement.DRIVER_AGREEMENT_VERSION", "3")
    assert applicant.asked() == NOTHING | {"documents": ["driver_photo"], "agreement": True}
    photo = applicant.new_files()["driver_photo"]
    assert applicant.send(driver_photo_file_id=photo).status_code == 422
    sent = applicant.send(
        driver_photo_file_id=photo, agreement_version="3", agreement_accepted=True
    )
    assert sent.status_code == 201, sent.text
    assert applicant.versions()[-1].agreement_version == "3"


@pytest.mark.parametrize("decided", [False, True])
def test_only_refused_details_can_be_answered(applicant, decided):
    if decided:
        applicant.ask_for("unreadable_evidence", driver_license=ACCEPTED, driver_photo=UNCLEAR)
        photo = applicant.new_files()["driver_photo"]
        assert applicant.send(driver_photo_file_id=photo).status_code == 201
    count = len(applicant.versions())
    waiting = applicant.send(driver_photo_file_id=applicant.new_files()["driver_photo"])
    assert refusal(waiting) == (409, "PERSON_PAYEE_RESUBMISSION_NOT_ALLOWED")
    assert applicant.asked() is None
    assert len(applicant.versions()) == count


def test_a_link_answers_only_for_its_own_applicant(applicant, db_client, db_sessionmaker, settings):
    applicant.ask_for("unreadable_evidence", driver_license=ACCEPTED, driver_photo=UNCLEAR)
    other = Applicant(db_client, db_sessionmaker, settings, suffix="two", car=False)
    photo = applicant.new_files()["driver_photo"]
    # Someone else's link neither answers for this applicant nor carries their file.
    assert applicant.send(token=other.token, driver_photo_file_id=photo).status_code == 409
    borrowed = applicant.send(driver_photo_file_id=other.new_files()["driver_photo"])
    absent = applicant.send(driver_photo_file_id=uuid4())
    assert refusal(borrowed) == refusal(absent)
    assert borrowed.status_code in {403, 404, 409, 422}
    made_up = applicant.send(token=applicant.token[:-1] + "!", driver_photo_file_id=photo)
    assert refusal(made_up) == (404, "ONBOARDING_ACCESS_INVALID")
    assert {row.version for row in applicant.versions()} == {1}
    assert applicant.asked()["documents"] == ["driver_photo"]


def test_a_first_send_still_needs_everything(db_client, db_sessionmaker, settings):
    token, _ = _register(db_client, db_sessionmaker, settings, suffix="first")
    files = _seed_clean_kyc_files(db_sessionmaker, email="person-payee-first@example.com")
    whole = _person_payee_payload(token, files, db_client)
    for part in ("nin", "driver_license_file_id", "driver_photo_file_id"):
        missing = db_client.post(
            DETAILS, json={key: value for key, value in whole.items() if key != part}
        )
        assert refusal(missing) == (422, "PERSON_PAYEE_INCOMPLETE")
    assert rows(db_sessionmaker, DriverKycSubmission) == []


def test_a_fleets_driver_is_never_asked_for_bank_details(db_client, db_sessionmaker, settings):
    fleet = add_fleet(db_sessionmaker)
    applicant = Applicant(db_client, db_sessionmaker, settings, suffix="fleet", fleet=fleet)
    applicant.ask_for("unreadable_evidence", driver_license=UNCLEAR, driver_photo=ACCEPTED)
    assert applicant.asked() == NOTHING | {"documents": ["driver_license"]}
    licence: UUID = applicant.new_files()["driver_license"]
    sent = applicant.send(driver_license_file_id=licence)
    assert sent.status_code == 201, sent.text
    assert applicant.versions()[-1].bank_account_version_id is None
