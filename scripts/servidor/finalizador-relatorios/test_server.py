import http.client
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import server
from document import DOCX_TYPE, inspect_docx, patch_pages
from test_document import fixture


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server.ORIGINS = {'https://site.test'}
        cls.httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join()

    def request(self, method='POST', data=b'bad', headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.httpd.server_port, timeout=5)
        connection.request(method, '/finalize', data, headers or {})
        response = connection.getresponse()
        result = response.status, dict(response.getheaders()), response.read()
        connection.close()
        return result

    def test_rejects_untrusted_origin_and_missing_session(self):
        self.assertEqual(self.request(headers={'Origin': 'https://other.test'})[0], 403)
        self.assertEqual(self.request()[0], 401)

    def test_preflight(self):
        status, headers, _ = self.request('OPTIONS', b'', {'Origin': 'https://site.test'})
        self.assertEqual(status, 204)
        self.assertEqual(headers['Access-Control-Allow-Origin'], 'https://site.test')
        self.assertIn('Authorization', headers['Access-Control-Allow-Headers'])

    @patch('server.identity', return_value=False)
    def test_inactive_profile(self, _):
        self.assertEqual(self.request(headers={'Authorization': 'Bearer test'})[0], 403)

    @patch('server.identity', return_value=True)
    def test_invalid_document_and_content_type(self, _):
        self.assertEqual(self.request(headers={'Authorization': 'Bearer test'})[0], 415)
        self.assertEqual(self.request(headers={'Authorization': 'Bearer test', 'Content-Type': DOCX_TYPE})[0], 400)

    @patch('server.identity', return_value=True)
    def test_binary_response_only_after_worker_success(self, _):
        class Worker:
            def __init__(self, args, **kwargs):
                source, target = Path(args[-2]), Path(args[-1])
                targets = inspect_docx(source.read_bytes())
                target.write_bytes(patch_pages(source.read_bytes(), {name: 1 for name in targets}, 10))

            def wait(self, timeout):
                return 0

        headers = {'Authorization': 'Bearer test', 'Content-Type': DOCX_TYPE, 'Origin': 'https://site.test'}
        with patch('server.subprocess.Popen', Worker):
            status, response_headers, data = self.request(data=fixture(), headers=headers)
        self.assertEqual(status, 200)
        self.assertEqual(response_headers['X-Capacitate-Finalized'], '1')
        self.assertEqual(response_headers['Content-Type'], DOCX_TYPE)
        self.assertEqual(inspect_docx(data), {'sec_intro', 'tab_1'})


if __name__ == '__main__':
    unittest.main()
