"""Run with Python 3.8+; configure SMTP settings in .env or the environment.
For local testing only, DEV_EMAIL_MODE=1 displays verification links and
password reset codes in the UI instead of sending email.
"""

import hashlib
import html
import http.cookies
import json
import os
import re
import secrets
import smtplib
import sqlite3
import ssl
import sys
import time
from contextlib import contextmanager
from email.message import EmailMessage
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from dotenv import load_dotenv


APP_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(APP_DIR, ".env"), override=True)
DATA_DIR = os.path.join(os.path.expanduser("~"), ".zizou-kitchen")
DATABASE_PATH = os.environ.get(
    "DATABASE_PATH", os.path.join(DATA_DIR, "accounts.sqlite3")
)
APP_BASE_URL = os.environ.get("APP_BASE_URL", "http://127.0.0.1:8000").rstrip("/")
SESSION_COOKIE = "zizou_session"
SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
VERIFICATION_TTL_SECONDS = 24 * 60 * 60
PASSWORD_RESET_TTL_SECONDS = 15 * 60
PASSWORD_RESET_RESEND_SECONDS = 60
PASSWORD_RESET_MAX_ATTEMPTS = 5
PASSWORD_ITERATIONS = 310_000
MAX_REQUEST_BYTES = 16_384
EMAIL_PATTERN = re.compile(r"^[^@\s]{1,64}@[^@\s.]+(?:\.[^@\s.]+)+$")
DEV_EMAIL_MODE = os.environ.get("DEV_EMAIL_MODE", "0")
SMTP_HOST = os.environ.get("SMTP_HOST", "smtp.gmail.com")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USERNAME = os.environ.get("SMTP_USERNAME", "")
SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD", "")
SMTP_FROM = os.environ.get("SMTP_FROM", SMTP_USERNAME)


def connect_database():
    connection = sqlite3.connect(DATABASE_PATH, timeout=5)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


@contextmanager
def database_connection():
    connection = connect_database()
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def initialize_database():
    os.makedirs(os.path.dirname(DATABASE_PATH) or ".", exist_ok=True)
    with database_connection() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                verified_at TEXT
            );
            CREATE TABLE IF NOT EXISTS verification_tokens (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS password_reset_codes (
                user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                salt TEXT NOT NULL,
                code_hash TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                requested_at INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sign_ins (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                signed_in_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS reviews (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                dish TEXT NOT NULL,
                rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
                review TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            """
        )


def hash_token(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def hash_password(password, salt=None):
    salt_bytes = secrets.token_bytes(16) if salt is None else bytes.fromhex(salt)
    password_hash = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt_bytes, PASSWORD_ITERATIONS
    )
    return salt_bytes.hex(), password_hash.hex()


def send_email(address, subject, body):
    host = SMTP_HOST
    username = SMTP_USERNAME
    password = SMTP_PASSWORD
    sender = SMTP_FROM
    port = SMTP_PORT

    if not host or not username or not password or not sender:
        raise RuntimeError("SMTP settings are incomplete.")

    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = sender
    message["To"] = address
    message.set_content(body)

    try:
        if port == 465:
            with smtplib.SMTP_SSL(
                host, port, timeout=15, context=ssl.create_default_context()
            ) as smtp:
                smtp.login(username, password)
                smtp.send_message(message)
        else:
            with smtplib.SMTP(host, port, timeout=15) as smtp:
                smtp.ehlo()
                smtp.starttls(context=ssl.create_default_context())
                smtp.ehlo()
                smtp.login(username, password)
                smtp.send_message(message)
        return None
    except (OSError, smtplib.SMTPException, ssl.SSLError) as error:
        raise EmailDeliveryError(f"{type(error).__name__}: {error}") from error


def send_verification_email(address, token):
    verification_url = f"{APP_BASE_URL}/api/verify?token={token}"
    if DEV_EMAIL_MODE == "1":
        return verification_url

    send_email(
        address,
        "Verify your Zizou's Kitchen account",
        "Use the link below to verify your email address. "
        "The link expires in 24 hours.\n\n"
        f"{verification_url}\n\n"
        "If you did not create this account, you can ignore this message.",
    )
    return None


def send_password_reset_code_email(address, code):
    if DEV_EMAIL_MODE == "1":
        return code

    send_email(
        address,
        "Your Zizou's Kitchen password reset code",
        "Use this code to reset your password. "
        "It expires in 15 minutes.\n\n"
        f"{code}\n\n"
        "If you did not request a password reset, you can ignore this message.",
    )
    return None


class EmailDeliveryError(Exception):
    pass


class RequestError(Exception):
    def __init__(self, message, status=HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.status = status


class AccountHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=APP_DIR, **kwargs)

    def log_message(self, message, *args):
        safe_path = urlsplit(self.path).path
        sys.stderr.write(
            "%s - %s - %s\n"
            % (self.address_string(), safe_path, message % args)
        )

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        if self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, status, data, extra_headers=None):
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if extra_headers:
            for name, value in extra_headers:
                self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def read_payload(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise RequestError("Invalid request length.") from error
        if length < 0 or length > MAX_REQUEST_BYTES:
            raise RequestError("Request is too large.")

        raw_body = self.rfile.read(length)
        content_type = self.headers.get("Content-Type", "").split(";", 1)[0]
        try:
            if content_type == "application/json":
                payload = json.loads(raw_body.decode("utf-8"))
            elif content_type == "application/x-www-form-urlencoded":
                values = parse_qs(raw_body.decode("utf-8"), max_num_fields=10)
                payload = {key: items[0] for key, items in values.items() if items}
            else:
                raise RequestError("Unsupported content type.")
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            raise RequestError("Invalid request body.") from error

        if not isinstance(payload, dict):
            raise RequestError("Invalid request body.")
        return payload

    @staticmethod
    def required_text(payload, name, maximum):
        value = payload.get(name)
        if not isinstance(value, str) or not value.strip() or len(value) > maximum:
            raise RequestError(f"Invalid {name}.")
        return value.strip()

    def do_GET(self):
        request = urlsplit(self.path)
        if request.path == "/api/me":
            try:
                self.get_current_user()
            except sqlite3.Error as error:
                sys.stderr.write(f"Account storage error: {error}\n")
                self.send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"error": "Account service is temporarily unavailable."},
                )
            return
        if request.path == "/api/reviews":
            try:
                self.get_reviews()
            except sqlite3.Error as error:
                sys.stderr.write(f"Review storage error: {error}\n")
                self.send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"error": "Reviews are temporarily unavailable."},
                )
            return
        if request.path == "/api/verify":
            self.show_verification_page(
                parse_qs(request.query).get("token", [""])[0]
            )
            return
        if request.path.startswith("/api/"):
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})
            return
        super().do_GET()

    def do_POST(self):
        route = urlsplit(self.path).path
        try:
            if route == "/api/sign-out":
                self.sign_out()
                return

            payload = self.read_payload()
            if route == "/api/sign-up":
                self.sign_up(payload)
            elif route == "/api/reviews":
                self.create_review(payload)
            elif route == "/api/password-reset/request":
                self.request_password_reset(payload)
            elif route == "/api/password-reset/confirm":
                self.confirm_password_reset(payload)
            elif route == "/api/sign-in":
                self.sign_in(payload)
            elif route == "/api/verify":
                self.verify_email(payload)
            else:
                self.send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})
        except RequestError as error:
            self.send_json(error.status, {"error": str(error)})
        except (EmailDeliveryError, RuntimeError, ValueError) as error:
            sys.stderr.write(f"Email delivery error: {error}\n")
            self.send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {
                    "error": (
                        "The email couldn't be sent. "
                        "Check the SMTP configuration and try again."
                    )
                },
            )
        except (sqlite3.Error, OSError) as error:
            sys.stderr.write(f"Account service error: {error}\n")
            self.send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"error": "Account service is temporarily unavailable."},
            )

    def sign_up(self, payload):
        name = self.required_text(payload, "name", 120)
        email = self.required_text(payload, "email", 254).lower()
        password = payload.get("password")
        if not EMAIL_PATTERN.fullmatch(email):
            raise RequestError("Enter a valid email address.")
        if not isinstance(password, str) or len(password) < 8 or len(password) > 256:
            raise RequestError("Password must be between 8 and 256 characters.")

        now = int(time.time())
        with database_connection() as connection:
            user = connection.execute(
                "SELECT id, verified_at FROM users WHERE email = ?", (email,)
            ).fetchone()
            if user and user["verified_at"]:
                self.send_json(
                    HTTPStatus.ACCEPTED,
                    {
                        "message": (
                            "If registration can proceed, a verification link "
                            "will be sent to this address."
                        )
                    },
                )
                return

            if user:
                user_id = user["id"]
            else:
                salt, password_hash = hash_password(password)
                cursor = connection.execute(
                    """
                    INSERT INTO users (name, email, salt, password_hash, created_at)
                    VALUES (?, ?, ?, ?, datetime('now'))
                    """,
                    (name, email, salt, password_hash),
                )
                user_id = cursor.lastrowid

            connection.execute(
                "DELETE FROM verification_tokens WHERE user_id = ?", (user_id,)
            )
            token = secrets.token_urlsafe(32)
            connection.execute(
                """
                INSERT INTO verification_tokens (token_hash, user_id, expires_at)
                VALUES (?, ?, ?)
                """,
                (hash_token(token), user_id, now + VERIFICATION_TTL_SECONDS),
            )

        verification_url = send_verification_email(email, token)
        response = {
            "message": (
                "Verification link created for local testing."
                if verification_url
                else (
                    "If registration can proceed, a verification link will be "
                    "sent to this address."
                )
            )
        }
        if verification_url:
            response["verificationUrl"] = verification_url
        self.send_json(
            HTTPStatus.ACCEPTED,
            response,
        )

    def request_password_reset(self, payload):
        email = self.required_text(payload, "email", 254).lower()
        if not EMAIL_PATTERN.fullmatch(email):
            raise RequestError("Enter a valid email address.")

        message = (
            "If a verified account exists for that email, "
            "a password reset code has been sent."
        )
        now = int(time.time())
        code = None
        user_id = None
        with database_connection() as connection:
            user = connection.execute(
                "SELECT id FROM users WHERE email = ? AND verified_at IS NOT NULL",
                (email,),
            ).fetchone()
            if user:
                user_id = user["id"]
                existing = connection.execute(
                    "SELECT requested_at FROM password_reset_codes WHERE user_id = ?",
                    (user_id,),
                ).fetchone()
                if (
                    not existing
                    or now - existing["requested_at"] >= PASSWORD_RESET_RESEND_SECONDS
                ):
                    code = f"{secrets.randbelow(1_000_000):06d}"
                    salt, code_hash = hash_password(code)
                    connection.execute(
                        """
                        INSERT INTO password_reset_codes
                            (user_id, salt, code_hash, expires_at, requested_at, attempts)
                        VALUES (?, ?, ?, ?, ?, 0)
                        ON CONFLICT(user_id) DO UPDATE SET
                            salt = excluded.salt,
                            code_hash = excluded.code_hash,
                            expires_at = excluded.expires_at,
                            requested_at = excluded.requested_at,
                            attempts = 0
                        """,
                        (
                            user_id,
                            salt,
                            code_hash,
                            now + PASSWORD_RESET_TTL_SECONDS,
                            now,
                        ),
                    )

        if code:
            try:
                local_code = send_password_reset_code_email(email, code)
            except (EmailDeliveryError, RuntimeError, ValueError) as error:
                sys.stderr.write(f"Password reset email delivery error: {error}\n")
                self.send_json(HTTPStatus.ACCEPTED, {"message": message})
                return

            response = {"message": message}
            if local_code:
                response["resetCode"] = local_code
            self.send_json(HTTPStatus.ACCEPTED, response)
            return

        self.send_json(HTTPStatus.ACCEPTED, {"message": message})

    def confirm_password_reset(self, payload):
        email = self.required_text(payload, "email", 254).lower()
        code = self.required_text(payload, "code", 6)
        password = payload.get("password")
        if not EMAIL_PATTERN.fullmatch(email):
            raise RequestError("Enter a valid email address.")
        if not re.fullmatch(r"\d{6}", code):
            raise RequestError("Enter the 6-digit reset code.")
        if not isinstance(password, str) or len(password) < 8 or len(password) > 256:
            raise RequestError("Password must be between 8 and 256 characters.")

        now = int(time.time())
        updated = False
        with database_connection() as connection:
            user = connection.execute(
                "SELECT id FROM users WHERE email = ? AND verified_at IS NOT NULL",
                (email,),
            ).fetchone()
            reset = (
                connection.execute(
                    "SELECT salt, code_hash, expires_at, attempts "
                    "FROM password_reset_codes WHERE user_id = ?",
                    (user["id"],),
                ).fetchone()
                if user
                else None
            )

            if reset and reset["expires_at"] > now:
                submitted_hash = hash_password(code, reset["salt"])[1]
                if (
                    reset["attempts"] < PASSWORD_RESET_MAX_ATTEMPTS
                    and secrets.compare_digest(submitted_hash, reset["code_hash"])
                ):
                    salt, password_hash = hash_password(password)
                    connection.execute(
                        "UPDATE users SET salt = ?, password_hash = ? WHERE id = ?",
                        (salt, password_hash, user["id"]),
                    )
                    connection.execute(
                        "DELETE FROM password_reset_codes WHERE user_id = ?",
                        (user["id"],),
                    )
                    connection.execute(
                        "DELETE FROM sessions WHERE user_id = ?", (user["id"],)
                    )
                    updated = True
                else:
                    attempts = reset["attempts"] + 1
                    if attempts >= PASSWORD_RESET_MAX_ATTEMPTS:
                        connection.execute(
                            "DELETE FROM password_reset_codes WHERE user_id = ?",
                            (user["id"],),
                        )
                    else:
                        connection.execute(
                            "UPDATE password_reset_codes SET attempts = ? "
                            "WHERE user_id = ?",
                            (attempts, user["id"]),
                        )
            elif user:
                connection.execute(
                    "DELETE FROM password_reset_codes WHERE user_id = ?",
                    (user["id"],),
                )

        if not updated:
            raise RequestError("The reset code is invalid or expired.")

        self.send_json(
            HTTPStatus.OK,
            {"message": "Password updated. You can now sign in."},
        )

    def get_reviews(self):
        with database_connection() as connection:
            reviews = connection.execute(
                """
                SELECT users.name, reviews.dish, reviews.rating, reviews.review
                FROM reviews
                JOIN users ON users.id = reviews.user_id
                ORDER BY reviews.id DESC
                """
            ).fetchall()
        self.send_json(HTTPStatus.OK, {"reviews": [dict(row) for row in reviews]})

    def create_review(self, payload):
        user = self.get_authenticated_user()
        if not user:
            raise RequestError(
                "Sign in to post a review.", HTTPStatus.UNAUTHORIZED
            )

        dish = self.required_text(payload, "dish", 60)
        review = self.required_text(payload, "review", 240)
        rating = payload.get("rating")
        if type(rating) is not int or not 1 <= rating <= 5:
            raise RequestError("Rating must be between 1 and 5.")

        with database_connection() as connection:
            connection.execute(
                """
                INSERT INTO reviews (user_id, dish, rating, review)
                VALUES (?, ?, ?, ?)
                """,
                (user["id"], dish, rating, review),
            )
        self.send_json(
            HTTPStatus.CREATED,
            {
                "review": {
                    "name": user["name"],
                    "dish": dish,
                    "rating": rating,
                    "review": review,
                }
            },
        )

    def sign_in(self, payload):
        email = self.required_text(payload, "email", 254).lower()
        password = payload.get("password")
        if not isinstance(password, str) or len(password) > 256:
            raise RequestError("Invalid email or password.", HTTPStatus.UNAUTHORIZED)

        with database_connection() as connection:
            user = connection.execute(
                """
                SELECT id, name, email, salt, password_hash, verified_at
                FROM users WHERE email = ?
                """,
                (email,),
            ).fetchone()
            if not user:
                hash_password(password, "0" * 32)
                raise RequestError(
                    "Invalid email or password.", HTTPStatus.UNAUTHORIZED
                )

            _, submitted_hash = hash_password(password, user["salt"])
            if not secrets.compare_digest(submitted_hash, user["password_hash"]):
                raise RequestError(
                    "Invalid email or password.", HTTPStatus.UNAUTHORIZED
                )
            if not user["verified_at"]:
                raise RequestError(
                    "Verify your email address before signing in.",
                    HTTPStatus.FORBIDDEN,
                )

            session_token = secrets.token_urlsafe(32)
            expires_at = int(time.time()) + SESSION_TTL_SECONDS
            connection.execute(
                "DELETE FROM sessions WHERE expires_at <= ?", (int(time.time()),)
            )
            connection.execute(
                "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
                (hash_token(session_token), user["id"], expires_at),
            )
            connection.execute(
                "INSERT INTO sign_ins (user_id, signed_in_at) VALUES (?, datetime('now'))",
                (user["id"],),
            )
            sign_in_count = connection.execute(
                "SELECT COUNT(*) FROM sign_ins WHERE user_id = ?", (user["id"],)
            ).fetchone()[0]

        cookie = http.cookies.SimpleCookie()
        cookie[SESSION_COOKIE] = session_token
        cookie[SESSION_COOKIE]["path"] = "/"
        cookie[SESSION_COOKIE]["httponly"] = True
        cookie[SESSION_COOKIE]["samesite"] = "Lax"
        cookie[SESSION_COOKIE]["max-age"] = SESSION_TTL_SECONDS
        if urlsplit(APP_BASE_URL).scheme == "https":
            cookie[SESSION_COOKIE]["secure"] = True

        self.send_json(
            HTTPStatus.OK,
            {
                "user": {
                    "name": user["name"],
                    "email": user["email"],
                    "signInCount": sign_in_count,
                }
            },
            [("Set-Cookie", cookie.output(header="").strip())],
        )

    def get_authenticated_user(self):
        cookie = http.cookies.SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except http.cookies.CookieError:
            return None

        session_cookie = cookie.get(SESSION_COOKIE)
        if not session_cookie:
            return None

        with database_connection() as connection:
            user = connection.execute(
                """
                SELECT users.id, users.name, users.email
                FROM sessions
                JOIN users ON users.id = sessions.user_id
                WHERE sessions.token_hash = ? AND sessions.expires_at > ?
                """,
                (hash_token(session_cookie.value), int(time.time())),
            ).fetchone()
            if not user:
                return None
            sign_in_count = connection.execute(
                "SELECT COUNT(*) FROM sign_ins WHERE user_id = ?", (user["id"],)
            ).fetchone()[0]

        return {
            "id": user["id"],
            "name": user["name"],
            "email": user["email"],
            "signInCount": sign_in_count,
        }

    def get_current_user(self):
        user = self.get_authenticated_user()
        if user:
            user = {
                "name": user["name"],
                "email": user["email"],
                "signInCount": user["signInCount"],
            }
        self.send_json(
            HTTPStatus.OK,
            {"user": user},
        )

    def sign_out(self):
        cookie = http.cookies.SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except http.cookies.CookieError:
            cookie = http.cookies.SimpleCookie()

        session_cookie = cookie.get(SESSION_COOKIE)
        if session_cookie:
            with database_connection() as connection:
                connection.execute(
                    "DELETE FROM sessions WHERE token_hash = ?",
                    (hash_token(session_cookie.value),),
                )

        expired_cookie = http.cookies.SimpleCookie()
        expired_cookie[SESSION_COOKIE] = ""
        expired_cookie[SESSION_COOKIE]["path"] = "/"
        expired_cookie[SESSION_COOKIE]["httponly"] = True
        expired_cookie[SESSION_COOKIE]["samesite"] = "Lax"
        expired_cookie[SESSION_COOKIE]["max-age"] = 0
        if urlsplit(APP_BASE_URL).scheme == "https":
            expired_cookie[SESSION_COOKIE]["secure"] = True
        self.send_json(
            HTTPStatus.OK,
            {"user": None},
            [("Set-Cookie", expired_cookie.output(header="").strip())],
        )

    def show_verification_page(self, token):
        if not token or len(token) > 128:
            self.send_error(HTTPStatus.BAD_REQUEST, "Invalid verification link.")
            return
        safe_token = html.escape(token, quote=True)
        page = f"""<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Verify your email</title>
<body>
  <main>
    <h1>Verify your email address</h1>
    <p>Continue to confirm this email address for your Zizou's Kitchen account.</p>
    <form action="/api/verify" method="post">
      <input type="hidden" name="token" value="{safe_token}">
      <button type="submit">Verify email</button>
    </form>
  </main>
</body>
</html>""".encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(page)))
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        )
        self.end_headers()
        self.wfile.write(page)

    def verify_email(self, payload):
        token = self.required_text(payload, "token", 128)
        now = int(time.time())
        with database_connection() as connection:
            verification = connection.execute(
                """
                SELECT user_id FROM verification_tokens
                WHERE token_hash = ? AND expires_at > ?
                """,
                (hash_token(token), now),
            ).fetchone()
            if not verification:
                raise RequestError("This verification link is invalid or expired.")

            connection.execute(
                "UPDATE users SET verified_at = datetime('now') WHERE id = ?",
                (verification["user_id"],),
            )
            connection.execute(
                "DELETE FROM verification_tokens WHERE user_id = ?",
                (verification["user_id"],),
            )

        self.send_response(HTTPStatus.SEE_OTHER)
        self.send_header("Location", "/?verified=1")
        self.send_header("Content-Length", "0")
        self.end_headers()


def main():
    parsed_base_url = urlsplit(APP_BASE_URL)
    if (
        parsed_base_url.scheme not in ("http", "https")
        or not parsed_base_url.netloc
        or parsed_base_url.path not in ("", "/")
        or parsed_base_url.query
        or parsed_base_url.fragment
    ):
        raise ValueError("APP_BASE_URL must be an http or https origin.")

    host = os.environ.get("HOST", "127.0.0.1")
    if DEV_EMAIL_MODE == "1" and (
        host not in ("127.0.0.1", "::1", "localhost")
        or parsed_base_url.hostname not in ("127.0.0.1", "::1", "localhost")
    ):
        raise ValueError(
            "DEV_EMAIL_MODE is only available when bound to a loopback address."
        )

    initialize_database()
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer((host, port), AccountHandler)
    server.daemon_threads = True
    print(f"Serving Zizou's Kitchen at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
