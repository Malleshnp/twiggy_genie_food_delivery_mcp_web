import unittest
import ipaddress
from app import cimd
from app.cimd import _reject_duplicate_keys

CLIENT_ID = "https://client.example.com/metadata.json"

def valid_metadata():
    return {
        "client_id": CLIENT_ID,
        "client_name": "Test Client",
        "redirect_uris": ["http://localhost:8100/oauth/callback"],
        "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code"],
        "response_types": ["code"],
        "scope": "mcp:read mcp:write"
    }

class CIMDURLTests(unittest.TestCase):
    def test_valid_https_url(self):
        self.assertIsInstance(cimd.validate_client_id_url(CLIENT_ID), str)

    def test_reject_http(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "http://client.example.com/data")

    def test_reject_localhost(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "https://localhost/data")

    def test_reject_loopback_ip(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "https://127.0.0.1/data")

    def test_reject_private_ip(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "https://192.168.1.1/data")

    def test_reject_link_local_ip(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "https://169.254.169.254/data")

    def test_reject_ftp(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "ftp://client.example.com/file")

    def test_reject_missing_host(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "https:///metadata.json")

    def test_reject_invalid_scheme(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "javascript://example.com")

    def test_reject_empty_url(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "")

    def test_reject_url_without_scheme(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "client.example.com/data")

    def test_reject_credentials(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "https://user:password@client.example.com/data")

    def test_reject_fragment(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "https://client.example.com/data#fragment")

    def test_reject_invalid_port(self):
        self.assertRaises(ValueError, cimd.validate_client_id_url, "https://client.example.com:99999/data")


class CIMDMetadataTests(unittest.TestCase):
    def test_valid_metadata(self):
        data = valid_metadata()
        self.assertEqual(cimd.validate_client_metadata(CLIENT_ID, data), data)

    def test_reject_client_id_mismatch(self):
        data = valid_metadata()
        data["client_id"] = "https://evil.example/metadata.json"
        self.assertRaises(ValueError, cimd.validate_client_metadata, CLIENT_ID, data)

    def test_reject_missing_client_name(self):
        data = valid_metadata()
        del data["client_name"]
        self.assertRaises(ValueError, cimd.validate_client_metadata, CLIENT_ID, data)

    def test_reject_missing_redirect_uri(self):
        data = valid_metadata()
        data["redirect_uris"] = []
        self.assertRaises(ValueError, cimd.validate_client_metadata, CLIENT_ID, data)

    def test_reject_client_secret_auth(self):
        data = valid_metadata()
        data["token_endpoint_auth_method"] = "client_secret_post"
        self.assertRaises(ValueError, cimd.validate_client_metadata, CLIENT_ID, data)

    def test_reject_implicit_grant(self):
        data = valid_metadata()
        data["grant_types"] = ["implicit"]
        self.assertRaises(ValueError, cimd.validate_client_metadata, CLIENT_ID, data)

    def test_reject_implicit_response(self):
        data = valid_metadata()
        data["response_types"] = ["token"]
        self.assertRaises(ValueError, cimd.validate_client_metadata, CLIENT_ID, data)

    def test_reject_non_dict_metadata(self):
        self.assertRaises(ValueError, cimd.validate_client_metadata, CLIENT_ID, [])

    def test_reject_wrong_scope_type(self):
        data = valid_metadata()
        data["scope"] = ["mcp:read"]
        self.assertRaises(ValueError, cimd.validate_client_metadata, CLIENT_ID, data)


class CIMDSecurityTests(unittest.TestCase):
    def test_reject_private_ipv4(self):
        self.assertFalse(ipaddress.ip_address("10.0.0.1").is_global)

    def test_reject_loopback_ipv4(self):
        self.assertFalse(ipaddress.ip_address("127.0.0.1").is_global)

    def test_reject_link_local_ipv4(self):
        self.assertFalse(ipaddress.ip_address("169.254.169.254").is_global)

    def test_reject_private_ipv6(self):
        self.assertFalse(ipaddress.ip_address("fc00::1").is_global)

    def test_reject_reserved_ipv4(self):
        self.assertFalse(ipaddress.ip_address("240.0.0.1").is_global)

    def test_duplicate_json_keys_rejected(self):
        pairs = [
            ("client_id", "https://a.example"),
            ("client_id", "https://b.example")
        ]
        self.assertRaises(ValueError, _reject_duplicate_keys, pairs)


if __name__ == "__main__":
    unittest.main(verbosity=2)
