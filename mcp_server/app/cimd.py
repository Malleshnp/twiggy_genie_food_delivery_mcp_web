
import asyncio
import ipaddress
import json
import socket
import time
import re

from urllib.parse import urlsplit

import aiohttp
from aiohttp.abc import AbstractResolver


# ---------------------------------------------------------
# CIMD security limits
# ---------------------------------------------------------

MAX_CLIENT_ID_LENGTH = 2048
MAX_DOCUMENT_SIZE = 64 * 1024
FETCH_TIMEOUT_SECONDS = 5
CACHE_TTL_SECONDS = 300

_metadata_cache = {}


# ---------------------------------------------------------
# URL validation
# ---------------------------------------------------------


def validate_client_id_url(client_id: str) -> str:
    if not isinstance(client_id, str):
        raise ValueError("client_id must be a URL")

    if not client_id or len(client_id) > MAX_CLIENT_ID_LENGTH:
        raise ValueError("Invalid client_id length")

    # Reject whitespace, control characters and parser-ambiguity characters.
    if (
        client_id != client_id.strip()
        or any(ord(ch) <= 32 or ord(ch) == 127 for ch in client_id)
        or "\\" in client_id
        or "#" in client_id
    ):
        raise ValueError("Invalid characters in client_id URL")

    try:
        parsed = urlsplit(client_id)
        hostname = parsed.hostname
        port = parsed.port
    except ValueError as exc:
        raise ValueError("Malformed client_id URL") from exc

    if parsed.scheme.lower() != "https":
        raise ValueError("client_id must use HTTPS")

    if not hostname:
        raise ValueError("client_id hostname is required")

    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Credentials are not allowed in client_id")

    if port not in (None, 443):
        raise ValueError("Only HTTPS port 443 is allowed")

    if "%" in parsed.netloc:
        raise ValueError("Encoded hostnames are not allowed")

    hostname = hostname.lower()

    # Reject trailing dots and Unicode hostnames.
    if hostname.endswith("."):
        raise ValueError("Trailing-dot hostnames are not allowed")

    try:
        hostname.encode("ascii")
    except UnicodeEncodeError as exc:
        raise ValueError("Use an ASCII IDNA hostname") from exc

    # Reject IPv4 and IPv6 literals, including legacy IPv4 formats
    # understood by common networking libraries.
    try:
        ipaddress.ip_address(hostname)
        raise ValueError("IP addresses are not allowed as client_id")
    except ValueError as exc:
        if str(exc) == "IP addresses are not allowed as client_id":
            raise

    try:
        socket.inet_aton(hostname)
        raise ValueError("Non-canonical IPv4 addresses are not allowed")
    except OSError:
        pass

    # Require a valid DNS hostname with ASCII labels.
    if len(hostname) > 253:
        raise ValueError("Hostname is too long")

    labels = hostname.split(".")

    if len(labels) < 2:
        raise ValueError("A fully qualified hostname is required")

    label_pattern = re.compile(
        r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$"
    )

    if any(
        not label or len(label) > 63 or not label_pattern.fullmatch(label)
        for label in labels
    ):
        raise ValueError("Invalid DNS hostname")

    if hostname == "localhost" or hostname.endswith(".localhost"):
        raise ValueError("Localhost is not allowed")

    return client_id


# ---------------------------------------------------------
# DNS resolver with public-IP enforcement
# ---------------------------------------------------------

class PublicDNSResolver(AbstractResolver):
    """
    Resolve hostnames and reject non-public IP addresses.

    The returned IP addresses are used by aiohttp's
    connector for the actual connection, rather than
    performing a separate DNS check followed by a
    second uncontrolled lookup.
    """

    async def resolve(self, host, port=0, family=socket.AF_INET):
        loop = asyncio.get_running_loop()

        try:
            results = await loop.getaddrinfo(
                host,
                port,
                family=family,
                type=socket.SOCK_STREAM,
                proto=socket.IPPROTO_TCP,
            )
        except OSError as exc:
            raise OSError("Client hostname DNS resolution failed") from exc

        resolved = []
        seen = set()

        for result in results:
            address = result[4][0]

            try:
                ip = ipaddress.ip_address(address)
            except ValueError:
                raise OSError("Invalid DNS address")

            if not ip.is_global:
                raise OSError("Client hostname resolved to a non-public IP")

            if (
                ip.is_private
                or ip.is_loopback
                or ip.is_link_local
                or ip.is_multicast
                or ip.is_reserved
                or ip.is_unspecified
            ):
                raise OSError("Unsafe DNS address")

            key = (str(ip), result[0])

            if key in seen:
                continue

            seen.add(key)

            resolved.append({
                "hostname": host,
                "host": str(ip),
                "port": port,
                "family": result[0],
                "proto": result[2],
                "flags": result[3],
            })

        if not resolved:
            raise OSError("No valid public IP addresses found")

        return resolved

    async def close(self):
        return None


# ---------------------------------------------------------
# Strict JSON parsing
# ---------------------------------------------------------

def _reject_duplicate_keys(pairs):
    result = {}

    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON keys are not allowed")
        result[key] = value

    return result


# ---------------------------------------------------------
# CIMD metadata validation
# ---------------------------------------------------------

def validate_client_metadata(client_id: str, metadata: dict) -> dict:
    """
    Validate the OAuth client metadata document.

    The client_id in the document must exactly match
    the URL used to retrieve the document.
    """

    if not isinstance(metadata, dict):
        raise ValueError("Client metadata must be a JSON object")

    if metadata.get("client_id") != client_id:
        raise ValueError("Metadata client_id does not match requested URL")

    client_name = metadata.get("client_name")

    if not isinstance(client_name, str) or not client_name.strip():
        raise ValueError("Missing or invalid client_name")

    redirect_uris = metadata.get("redirect_uris")

    if (
        not isinstance(redirect_uris, list)
        or not redirect_uris
        or len(redirect_uris) > 20
    ):
        raise ValueError("Invalid redirect_uris")

    for redirect_uri in redirect_uris:
        if not isinstance(redirect_uri, str) or not redirect_uri:
            raise ValueError("Invalid redirect URI")

        if len(redirect_uri) > 2048:
            raise ValueError("Redirect URI is too long")

        try:
            parsed = urlsplit(redirect_uri)
        except ValueError:
            raise ValueError("Malformed redirect URI")

        if not parsed.scheme:
            raise ValueError("Redirect URI must be absolute")

        if parsed.fragment:
            raise ValueError("Redirect URI fragments are not allowed")

        if parsed.username or parsed.password:
            raise ValueError("Redirect URI credentials are not allowed")

        if parsed.scheme.lower() in ("http", "https") and not parsed.hostname:
            raise ValueError("Invalid HTTP redirect URI")

    if metadata.get("token_endpoint_auth_method") != "none":
        raise ValueError("Only public clients using auth method 'none' are supported")

    grant_types = metadata.get("grant_types")

    if not isinstance(grant_types, list):
        raise ValueError("Invalid grant_types")

    if "authorization_code" not in grant_types:
        raise ValueError("authorization_code grant is required")

    response_types = metadata.get("response_types")

    if not isinstance(response_types, list):
        raise ValueError("Invalid response_types")

    if "code" not in response_types:
        raise ValueError("Authorization code response type is required")

    scope = metadata.get("scope")

    if scope is not None and not isinstance(scope, str):
        raise ValueError("Invalid scope metadata")

    return metadata


# ---------------------------------------------------------
# Fetch and cache client metadata
# ---------------------------------------------------------

async def fetch_client_metadata(client_id: str) -> dict:
    """
    Fetch a CIMD document securely.

    Security controls:
      - HTTPS only
      - Public DNS resolution
      - DNS-pinned connection
      - No redirects
      - No environment proxy
      - TLS certificate verification
      - Short timeout
      - Response-size limit
      - JSON duplicate-key rejection
      - Metadata validation
      - Short metadata cache
    """

    validate_client_id_url(client_id)

    cached = _metadata_cache.get(client_id)

    if cached and cached["expires_at"] > time.monotonic():
        return cached["metadata"]

    resolver = PublicDNSResolver()

    connector = aiohttp.TCPConnector(
        resolver=resolver,
        use_dns_cache=False,
        limit=5,
        ssl=True,
    )

    timeout = aiohttp.ClientTimeout(
        total=FETCH_TIMEOUT_SECONDS,
        connect=3,
        sock_read=3,
    )

    headers = {
        "Accept": "application/json",
        "User-Agent": "Twiggy-Genie-MCP/1.0",
    }

    try:
        async with aiohttp.ClientSession(
            connector=connector,
            timeout=timeout,
            trust_env=False,
            headers=headers,
        ) as session:

            async with session.get(
                client_id,
                allow_redirects=False,
                max_redirects=0,
            ) as response:

                if response.status != 200:
                    raise ValueError(
                        f"Client metadata returned HTTP {response.status}"
                    )

                content_type = (
                    response.headers.get("Content-Type", "")
                    .split(";", 1)[0]
                    .strip()
                    .lower()
                )

                if not (
                    content_type == "application/json"
                    or content_type.endswith("+json")
                ):
                    raise ValueError("Client metadata must be JSON")

                content_length = response.headers.get("Content-Length")

                if content_length:
                    try:
                        if int(content_length) > MAX_DOCUMENT_SIZE:
                            raise ValueError("Client metadata document is too large")
                    except ValueError as exc:
                        if str(exc) == "Client metadata document is too large":
                            raise
                        raise ValueError("Invalid Content-Length")

                body = bytearray()

                async for chunk in response.content.iter_chunked(8192):
                    body.extend(chunk)

                    if len(body) > MAX_DOCUMENT_SIZE:
                        raise ValueError("Client metadata document is too large")

        metadata = json.loads(
            body.decode("utf-8"),
            object_pairs_hook=_reject_duplicate_keys,
        )

        metadata = validate_client_metadata(client_id, metadata)

        _metadata_cache[client_id] = {
            "metadata": metadata,
            "expires_at": time.monotonic() + CACHE_TTL_SECONDS,
        }

        return metadata

    except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as exc:
        raise ValueError("Unable to securely retrieve client metadata") from exc
