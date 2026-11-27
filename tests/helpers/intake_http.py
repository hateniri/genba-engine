import io
import json

import server


def intake_request(method, path, *, payload=None, raw=None, origin='http://localhost',
                   peer='127.0.0.1', content_type='application/json', forwarded=None,
                   host='localhost', extra_headers=()):
    class Handler(server.Handler):
        def log_message(self, *_args):
            pass

    body = raw if raw is not None else json.dumps(payload).encode() if payload is not None else b''
    headers = [f'Content-Type: {content_type}', f'Content-Length: {len(body)}', *extra_headers]
    if host is not None:
        headers.append(f'Host: {host}')
    if origin is not None:
        headers.append(f'Origin: {origin}')
    if forwarded is not None:
        headers.append(f'X-Forwarded-For: {forwarded}')
    request = '\r\n'.join([f'{method} {path} HTTP/1.1', *headers, '', '']).encode() + body
    response = io.BytesIO()

    class Connection:
        def makefile(self, *_args):
            return io.BytesIO(request)

        def sendall(self, data):
            response.write(data)

    Handler(Connection(), (peer, 0), object())
    header, content = response.getvalue().split(b'\r\n\r\n', 1)
    return int(header.split()[1]), json.loads(content)
