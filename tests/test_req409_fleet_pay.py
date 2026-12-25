"""REQ-409: a fleet's pay is sent to nobody yet, and a driver who joins a fleet still gets
what they earned alone (D235)."""

from decimal import Decimal

import pytest
from conftest import auth_headers
from fleet_fixtures import CRYPTO, PASSWORD, add_fleet, code_of, emails, put_in_fleet, rows, staff
from payout_fixtures import (
    PAY_DAY,
    clean_graph,
    execute,
    in_session,
    install_automatic,
    lines,
    pay,
    provider_says,
    ready_total,
    run_week,
    send_due,
)
from sqlalchemy import delete, update

from app.adapters.disbursement import FakeDisbursementAdapter
from app.core.errors import AppError
from app.models.notification import NotificationType
from app.models.payee import Payee, PayeeType
from app.models.payout import AssignmentRuleBinding
from app.models.user import User
from app.services.payees import VerifiedBankAccountDetails, add_own_bank_account_version

ADDED = NotificationType.DRIVER_BANK_ACCOUNT_ADDED
BANK = {
    "account_name": "Ada Batch",
    "account_number": "0987654321",
    "bank_code": "058",
    "verification_reference": "TRF-0042",
}


def set_job_fleet(db, graph, fleet_id) -> None:
    execute(
        db,
        update(AssignmentRuleBinding)
        .where(AssignmentRuleBinding.assignment_id == graph.assignment.id)
        .values(fleet_id=fleet_id),
    )


def to_pay(db, settings, graph) -> Decimal:
    return in_session(
        db,
        lambda session: ready_total(session, (graph.profile.id,), settings=settings, now=PAY_DAY),
        now=PAY_DAY,
    )


@pytest.mark.parametrize("still_a_member", [True, False])
def test_pay_from_a_fleets_job_is_sent_to_nobody_yet(
    postgis_db_sessionmaker, settings, accounts_paid_before, still_a_member
):
    """Not by the weekly run and not by Finance, whoever the driver drives for now. Pay
    whose job has no record of its terms is held as well."""
    db = postgis_db_sessionmaker
    fleet = add_fleet(db)
    own, fleets, unknown = (clean_graph(db, settings, tag) for tag in ("own", "fleets", "unknown"))
    set_job_fleet(db, fleets, fleet.id)
    execute(
        db,
        delete(AssignmentRuleBinding).where(
            AssignmentRuleBinding.assignment_id == unknown.assignment.id
        ),
    )
    if still_a_member:
        put_in_fleet(db, fleets.profile.id, fleet.id)
    for graph in (fleets, unknown):
        with pytest.raises(AppError) as error:
            pay(db, graph, expected="1000.00")
        assert error.value.code == "PAYOUT_AMOUNT_CHANGED"
    install_automatic(db)
    run_week(db, settings)
    assert {line.driver for line in lines(db)} == {own.profile.id}


def test_a_driver_who_joins_a_fleet_is_still_paid_what_they_earned_alone(
    postgis_db_client, postgis_db_sessionmaker, settings
):
    """Their payment fails after they joined. Finance adds a new account, Pay sends it
    there, and the form is gone once nothing is owed."""
    client, db = postgis_db_client, postgis_db_sessionmaker
    graph, single = clean_graph(db, settings, "joins"), clean_graph(db, settings, "single")
    fake = FakeDisbursementAdapter()
    finance, operations = staff(client, db, "finance"), staff(client, db, "operations")

    def account(driver):
        record = client.get(f"/api/v1/admin/drivers/{driver.profile.id}", headers=finance)
        return record.json()["own_account"]

    assert account(graph) is None
    fleet = add_fleet(db)
    put_in_fleet(db, graph.profile.id, fleet.id)
    assert account(graph)["checked"] is True and account(single) is None
    pay(db, graph)
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "failed")
    owed = account(graph)
    [payee] = rows(db, Payee, Payee.subject_id == graph.profile.id)
    assert (owed["payee_id"], owed["checked"]) == (str(payee.id), True)

    path = f"/api/v1/admin/payees/{owed['payee_id']}/bank-account-versions"
    assert client.post(path, headers=operations, json=BANK).status_code == 403
    before = len(emails(db, ADDED))
    added = client.post(path, headers=finance, json=BANK)
    assert added.status_code == 201, added.text
    [*_, notice] = emails(db, ADDED)
    assert len(emails(db, ADDED)) == before + 1
    assert notice.recipient_user_id == graph.driver.id and "0987654321" not in str(notice.payload)
    assert account(graph)["bank_account_version_id"] == added.json()["id"]

    pay(db, graph)
    send_due(db, settings, fake)
    again = lines(db)[-1]
    assert again.status == "submitted", again
    provider_says(db, fake, again.id, "succeeded")
    assert account(graph) is None


def test_finance_is_asked_to_check_the_own_account_of_a_driver_who_joined_a_fleet(
    postgis_db_client, postgis_db_sessionmaker, settings
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    graph = clean_graph(db, settings, "unchecked")
    [payee] = rows(db, Payee, Payee.payee_type == PayeeType.DRIVER)

    async def new_details(session):
        user = await session.get_one(User, graph.driver.id)
        await add_own_bank_account_version(
            session,
            payee_id=payee.id,
            details=VerifiedBankAccountDetails(
                account_name="Ada Batch", account_number="0987654321", bank_code="058"
            ),
            verification_reference="sent-by-the-driver",
            actor_user_id=user.id,
            crypto=CRYPTO,
        )

    in_session(db, new_details)
    finance = staff(client, db, "finance")

    def waiting():
        badges = client.get("/api/v1/admin/badge-summary", headers=finance).json()
        page = client.get(
            "/api/v1/admin/drivers", headers=finance, params={"review": "bank_check"}
        ).json()
        assert badges["source_counts"]["bank_checks"] == page["total"] == len(page["items"])
        return page["items"]

    assert waiting() == []
    fleet = add_fleet(db)
    put_in_fleet(db, graph.profile.id, fleet.id)
    [listed] = waiting()
    assert listed["id"] == str(graph.profile.id) and listed["waiting_since"]
    assert to_pay(db, settings, graph) == 0
    record = client.get(f"/api/v1/admin/drivers/{graph.profile.id}", headers=finance).json()
    version = record["own_account"]["bank_account_version_id"]
    assert record["own_account"]["checked"] is False
    checked = client.post(
        f"/api/v1/admin/payees/bank-account-versions/{version}/payout-verification",
        headers=finance,
        json={"verification_reference": "TRF-0043"},
    )
    assert checked.status_code == 200, checked.text
    assert waiting() == []
    # Pay from the fleet's jobs asks for nothing.
    set_job_fleet(db, graph, fleet.id)
    record = client.get(f"/api/v1/admin/drivers/{graph.profile.id}", headers=finance).json()
    assert record["own_account"] is None


def test_a_fleet_owner_reads_no_drivers_pay(postgis_db_client, postgis_db_sessionmaker, settings):
    client, db = postgis_db_client, postgis_db_sessionmaker
    graph = clean_graph(db, settings, "private")
    fleet = add_fleet(db)
    put_in_fleet(db, graph.profile.id, fleet.id)
    owner = auth_headers(client, fleet.email, PASSWORD)
    for path in ("driver/earnings/summary", "driver/earnings/ledger", "admin/drivers"):
        answer = client.get(f"/api/v1/{path}", headers=owner)
        assert (answer.status_code, code_of(answer)) == (403, "FORBIDDEN_ROLE"), path
