"""Paystack for the whole-system journeys: api.paystack.co and checkout.paystack.com over
HTTPS inside the test stack, so Cardvert's own Paystack code runs unchanged (REQ-435).

It keeps what it was asked in memory and answers in Paystack's published shapes. Nothing
settles by itself: a card payment ends on the checkout page, and a transfer ends when the
journey says what the bank did, through the plain HTTP desk on port 8080:

  GET  /                        every account, payment, transfer and webhook so far
  POST /accounts                {"bank_code", "account_number", "account_name"}: open one
  POST /transfers/<reference>   {"status": "success" | "failed" | "reversed"}: the bank's answer
  POST /webhooks/<number>       send that webhook again, byte for byte
"""

import hashlib
import hmac
import html
import json
import os
import ssl
import threading
import urllib.error
import urllib.request
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlencode, urlsplit

SECRET = os.environ["PAYSTACK_SECRET_KEY"]
WEBHOOK_URL = "http://api:8000/api/v1/webhooks/paystack"
BANKS = {"057": "Zenith Bank", "058": "Guaranty Trust Bank", "044": "Access Bank"}

lock = threading.RLock()
accounts: dict[tuple[str, str], str] = {}
payments: dict[str, dict] = {}
recipients: dict[str, dict] = {}
transfers: dict[str, dict] = {}
webhooks: list[dict] = []


class Refused(Exception):
    """Paystack's answer to a request it does not accept."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def deliver(webhook: dict) -> dict:
    body = webhook["body"].encode()
    request = urllib.request.Request(
        WEBHOOK_URL,
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Paystack-Signature": hmac.new(SECRET.encode(), body, hashlib.sha512).hexdigest(),
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            answer = {"status": response.status, "answer": json.load(response)}
    except urllib.error.HTTPError as error:
        answer = {"status": error.code, "answer": error.read().decode(errors="replace")}
    webhook["deliveries"].append(answer)
    return answer


def announce(event: str, data: dict) -> dict:
    webhook = {
        "event": event,
        "reference": data["reference"],
        "body": json.dumps({"event": event, "data": data}),
        "deliveries": [],
    }
    webhooks.append(webhook)
    return deliver(webhook)


# --- api.paystack.co ----------------------------------------------------------------


def api(method: str, path: str, query: dict[str, str], body: dict) -> dict:
    segments = path.strip("/").split("/")
    match method, segments:
        case "GET", ["bank"]:
            rows = [
                {"name": name, "code": code, "active": True, "is_deleted": False}
                for code, name in BANKS.items()
            ]
            return {"data": rows, "meta": {"next": None}}
        case "GET", ["bank", "resolve"]:
            number = query["account_number"]
            name = accounts.get((query["bank_code"], number))
            if name is None:
                raise Refused(422, "Could not resolve account name. Check parameters or try again.")
            return {"data": {"account_number": number, "account_name": name}}
        case "POST", ["transaction", "initialize"]:
            reference = body["reference"]
            if reference in payments:
                raise Refused(400, "Duplicate Transaction Reference")
            if not body["amount"].isdecimal() or int(body["amount"]) <= 0:
                raise Refused(400, "Invalid amount")
            code = hashlib.sha256(reference.encode()).hexdigest()[:15]
            payments[reference] = {
                "id": len(payments) + 1,
                "domain": "test",
                "status": "abandoned",
                "reference": reference,
                "amount": int(body["amount"]),
                "currency": body["currency"],
                "channel": "card",
                "gateway_response": "The transaction was not completed",
                "paid_at": None,
                "created_at": now(),
                "metadata": json.loads(body["metadata"]),
                "customer": {
                    "email": body["email"],
                    "first_name": None,
                    "last_name": None,
                    "customer_code": f"CUS_{code}",
                },
                "authorization": {},
                "access_code": code,
                "callback_url": body["callback_url"],
            }
            return {
                "data": {
                    "authorization_url": f"https://checkout.paystack.com/{code}",
                    "access_code": code,
                    "reference": reference,
                }
            }
        case "GET", ["transaction", "verify", reference]:
            payment = payments.get(unquote(reference))
            if payment is None:
                raise Refused(404, "Transaction reference not found.")
            return {"data": payment}
    return transfer_api(method, segments, body)


def transfer_api(method: str, segments: list[str], body: dict) -> dict:
    match method, segments:
        case "POST", ["transferrecipient"]:
            bank, number = body["bank_code"], body["account_number"]
            if (bank, number) not in accounts:
                raise Refused(400, "Account number is invalid")
            code = "RCP_" + hashlib.sha256(f"{bank}:{number}".encode()).hexdigest()[:15]
            recipients[code] = {
                "active": True,
                "domain": "test",
                "currency": body["currency"],
                "name": body["name"],
                "recipient_code": code,
                "type": "nuban",
                "details": {
                    "account_number": number,
                    "account_name": accounts[bank, number],
                    "bank_code": bank,
                    "bank_name": BANKS.get(bank),
                },
            }
            return {"data": recipients[code]}
        case "POST", ["transfer"]:
            reference = body["reference"]
            if reference in transfers:
                raise Refused(400, "Please provide a unique reference. Customer already exists")
            if body["recipient"] not in recipients or body["amount"] <= 0:
                raise Refused(400, "Transfer recipient or amount is invalid")
            transfers[reference] = {
                "id": len(transfers) + 1,
                "domain": "test",
                "status": "pending",
                "reference": reference,
                "amount": body["amount"],
                "currency": body["currency"],
                "reason": body["reason"],
                "source": "balance",
                "transfer_code": "TRF_" + hashlib.sha256(reference.encode()).hexdigest()[:15],
                "recipient": recipients[body["recipient"]],
                "gateway_response": None,
                "createdAt": now(),
                "updatedAt": now(),
            }
            return {"data": transfers[reference]}
        case "GET", ["transfer", "verify", reference] if reference in transfers:
            return {"data": transfers[reference]}
        case "GET", ["transfer", code]:
            for transfer in transfers.values():
                if transfer["transfer_code"] == code:
                    return {"data": transfer}
    raise Refused(404, "Not found")


# --- checkout.paystack.com ----------------------------------------------------------


def checkout_page(payment: dict, said: str = "") -> str:
    amount = f"{payment['currency']} {payment['amount'] / 100:,.2f}"
    return f"""<!doctype html><html lang="en"><title>Paystack checkout (test)</title>
<h1>Pay {amount}</h1><p>{html.escape(payment["customer"]["email"])}</p>
<p role="status">{said}</p><form method="post">
<button name="card" value="good">Pay {amount}</button>
<button name="card" value="declined">Pay with a card that is declined</button></form></html>"""


def finish_payment(payment: dict, card: str) -> str | None:
    """Where the browser goes next, or None to stay on the page. As at Paystack, the
    webhook is sent before the customer is back."""
    if payment["status"] != "success":
        if card != "good":
            payment.update(status="failed", gateway_response="Declined")
            return None
        payment.update(status="success", gateway_response="Successful", paid_at=now())
        announce("charge.success", payment)
    query = urlencode({"trxref": payment["reference"], "reference": payment["reference"]})
    return f"{payment['callback_url']}?{query}"


# --- the desk -----------------------------------------------------------------------


def desk(method: str, path: str, body: dict) -> dict:
    match method, path.strip("/").split("/"):
        case "GET", [""]:
            return {
                "payments": list(payments.values()),
                "transfers": list(transfers.values()),
                "webhooks": webhooks,
            }
        case "POST", ["accounts"]:
            accounts[body["bank_code"], body["account_number"]] = body["account_name"]
            return {}
        case "POST", ["transfers", reference]:
            transfer = transfers[reference]
            transfer.update(status=body["status"], updatedAt=now())
            if body["status"] != "success":
                transfer["gateway_response"] = "The account can't receive this payment"
            return announce(f"transfer.{body['status']}", transfer)
        case "POST", ["webhooks", number]:
            return deliver(webhooks[int(number)])
    raise Refused(404, "Not found")


class Handler(BaseHTTPRequestHandler):
    def answer(self, status: int, body: str, content_type: str) -> None:
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_request(self) -> None:
        url = urlsplit(self.path)
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        host = (self.headers.get("Host") or "").split(":")[0]
        with lock:
            if self.server.server_port == 443 and host == "checkout.paystack.com":
                self.checkout(url.path.strip("/"), parse_qs(raw))
                return
            try:
                body = json.loads(raw) if raw else {}
                if self.server.server_port != 443:
                    result = desk(self.command, url.path, body)
                elif self.headers.get("Authorization") != f"Bearer {SECRET}":
                    raise Refused(401, "Invalid key")
                else:
                    query = {name: values[0] for name, values in parse_qs(url.query).items()}
                    result = api(self.command, url.path, query, body)
                    result = {"status": True, "message": "OK", **result}
                self.answer(200, json.dumps(result), "application/json")
            except Refused as refusal:
                refused = {"status": False, "message": str(refusal)}
                self.answer(refusal.status, json.dumps(refused), "application/json")

    def checkout(self, code: str, form: dict[str, list[str]]) -> None:
        payment = next((p for p in payments.values() if p["access_code"] == code), None)
        if payment is None:
            self.answer(404, "Not found", "text/plain")
        elif self.command == "GET":
            self.answer(200, checkout_page(payment), "text/html; charset=utf-8")
        elif back := finish_payment(payment, form["card"][0]):
            # A script, as on Paystack's page: a browser stops a form that ends on plain HTTP.
            page = f"<script>location.replace({json.dumps(back)})</script>"
            self.answer(200, page, "text/html; charset=utf-8")
        else:
            page = checkout_page(payment, "Your card was declined.")
            self.answer(200, page, "text/html; charset=utf-8")

    do_GET = do_POST = handle_request


def main() -> None:
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("/journeys-tls/paystack.pem", "/journeys-tls/paystack.key")
    secure = ThreadingHTTPServer(("", 443), Handler)
    secure.socket = tls.wrap_socket(secure.socket, server_side=True)
    threading.Thread(target=secure.serve_forever, daemon=True).start()
    ThreadingHTTPServer(("", 8080), Handler).serve_forever()


if __name__ == "__main__":
    main()
