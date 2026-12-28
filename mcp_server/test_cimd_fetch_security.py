import unittest
import json
import socket
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app import cimd

CLIENT_ID = "https://client.example.com/metadata.json"

def valid_body():
    return json.dumps({
        "client_id": CLIENT_ID,
        "client_name": "Test Client",
        "redirect_uris": ["http://localhost:8100/oauth/callback"],
        "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code"],
        "response_types": ["code"],
        "scope": "mcp:read mcp:write"
    }).encode()


class FakeContent:
    def __init__(self, body):
        self.body = body

    async def iter_chunked(self, size):
        yield self.body


class FakeResponse:
    def __init__(self, status=200, content_type="application/json",
                 body=None, content_length=None):
        self.status = status
        self.headers = {"Content-Type": content_type}
        if content_length is not None:
            self.headers["Content-Length"] = str(content_length)
        self.content = FakeContent(body if body is not None else valid_body())


class FakeRequest:
    def __init__(self, response):
        self.response = response

    async def __aenter__(self):
        return self.response

    async def __aexit__(self, *args):
        return False


class FakeSession:
    instances = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.response = FakeResponse()
        self.request_kwargs = None
        FakeSession.instances.append(self)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        connector = self.kwargs.get("connector")
        if connector:
            await connector.close()
        return False

    def get(self, url, **kwargs):
        self.request_kwargs = kwargs
        return FakeRequest(self.response)


class CIMDDNSTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.loop = SimpleNamespace(
            getaddrinfo=AsyncMock()
        )
        self.patch_loop = patch.object(
            cimd.asyncio, "get_running_loop",
            return_value=self.loop
        )
        self.patch_loop.start()

    async def asyncTearDown(self):
        self.patch_loop.stop()

    def dns_result(self, address):
        return (
            socket.AF_INET,
            socket.SOCK_STREAM,
            socket.IPPROTO_TCP,
            "",
            (address, 443)
        )

    async def test_public_dns_accepted(self):
        self.loop.getaddrinfo.return_value = [
            self.dns_result("8.8.8.8")
        ]
        result = await cimd.PublicDNSResolver().resolve(
            "client.example.com", 443
        )
        self.assertEqual(result[0]["host"], "8.8.8.8")

    async def test_private_dns_rejected(self):
        self.loop.getaddrinfo.return_value = [
            self.dns_result("192.168.1.10")
        ]
        with self.assertRaises(OSError):
            await cimd.PublicDNSResolver().resolve(
                "client.example.com", 443
            )

    async def test_mixed_public_private_dns_rejected(self):
        self.loop.getaddrinfo.return_value = [
            self.dns_result("8.8.8.8"),
            self.dns_result("127.0.0.1")
        ]
        with self.assertRaises(OSError):
            await cimd.PublicDNSResolver().resolve(
                "client.example.com", 443
            )

    async def test_dns_failure_rejected(self):
        self.loop.getaddrinfo.side_effect = OSError("DNS failure")
        with self.assertRaises(OSError):
            await cimd.PublicDNSResolver().resolve(
                "client.example.com", 443
            )


class CIMDFetchTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        cimd._metadata_cache.clear()
        FakeSession.instances.clear()
        self.patcher = patch.object(
            cimd.aiohttp, "ClientSession",
            side_effect=lambda **kwargs: FakeSession(**kwargs)
        )
        self.patcher.start()

    async def asyncTearDown(self):
        self.patcher.stop()
        cimd._metadata_cache.clear()

    async def test_valid_metadata_fetch(self):
        result = await cimd.fetch_client_metadata(CLIENT_ID)
        self.assertEqual(result["client_id"], CLIENT_ID)

    async def test_redirect_rejected(self):
        FakeSession.response_status = 302
        original = FakeSession.__init__

        def init(self, **kwargs):
            original(self, **kwargs)
            self.response = FakeResponse(status=302)

        with patch.object(FakeSession, "__init__", init):
            with self.assertRaisesRegex(ValueError, "HTTP 302"):
                await cimd.fetch_client_metadata(CLIENT_ID)

    async def test_invalid_content_type_rejected(self):
        original = FakeSession.__init__

        def init(self, **kwargs):
            original(self, **kwargs)
            self.response = FakeResponse(
                content_type="text/html"
            )

        with patch.object(FakeSession, "__init__", init):
            with self.assertRaisesRegex(ValueError, "must be JSON"):
                await cimd.fetch_client_metadata(CLIENT_ID)

    async def test_content_length_limit_enforced(self):
        original = FakeSession.__init__

        def init(self, **kwargs):
            original(self, **kwargs)
            self.response = FakeResponse(
                content_length=cimd.MAX_DOCUMENT_SIZE + 1
            )

        with patch.object(FakeSession, "__init__", init):
            with self.assertRaisesRegex(ValueError, "too large"):
                await cimd.fetch_client_metadata(CLIENT_ID)

    async def test_streamed_size_limit_enforced(self):
        original = FakeSession.__init__

        def init(self, **kwargs):
            original(self, **kwargs)
            self.response = FakeResponse(
                body=b"x" * (cimd.MAX_DOCUMENT_SIZE + 1)
            )

        with patch.object(FakeSession, "__init__", init):
            with self.assertRaisesRegex(ValueError, "too large"):
                await cimd.fetch_client_metadata(CLIENT_ID)

    async def test_duplicate_json_keys_rejected(self):
        body = (
            b'{"client_id":"https://client.example.com/metadata.json",'
            b'"client_id":"https://evil.example"}'
        )
        original = FakeSession.__init__

        def init(self, **kwargs):
            original(self, **kwargs)
            self.response = FakeResponse(body=body)

        with patch.object(FakeSession, "__init__", init):
            with self.assertRaisesRegex(ValueError, "Duplicate JSON"):
                await cimd.fetch_client_metadata(CLIENT_ID)

    async def test_cache_reuses_metadata(self):
        first = await cimd.fetch_client_metadata(CLIENT_ID)
        count = len(FakeSession.instances)
        second = await cimd.fetch_client_metadata(CLIENT_ID)

        self.assertEqual(first, second)
        self.assertEqual(len(FakeSession.instances), count)

    async def test_proxy_and_redirect_protections_configured(self):
        await cimd.fetch_client_metadata(CLIENT_ID)

        session = FakeSession.instances[-1]
        self.assertFalse(session.kwargs["trust_env"])
        self.assertFalse(session.request_kwargs["allow_redirects"])
        self.assertEqual(session.request_kwargs["max_redirects"], 0)

        connector = session.kwargs["connector"]
        self.assertFalse(connector._use_dns_cache)


if __name__ == "__main__":
    unittest.main(verbosity=2)
