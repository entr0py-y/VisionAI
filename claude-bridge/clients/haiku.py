"""from haiku import ask
ask("What is in this photo?", images=["photo.jpg"])["text"]
"""
import base64, json, os, urllib.error, urllib.request
from pathlib import Path

URL = os.environ.get("HAIKU_BRIDGE_URL", "http://127.0.0.1:8787")


class HaikuError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def _token():
    return os.environ.get("HAIKU_BRIDGE_TOKEN") or (Path(__file__).resolve().parent.parent / ".token").read_text().strip()


def ask(prompt, images=(), timeout=90, **options):
    """images: file paths or bytes. options: system, schema, effort. With a schema the answer is in ["data"]."""
    raw = [i if isinstance(i, bytes) else Path(i).read_bytes() for i in images]
    body = {"prompt": prompt, "images": [base64.b64encode(r).decode() for r in raw], **options}
    req = urllib.request.Request(f"{URL}/ask", json.dumps(body).encode(),
                                 {"Authorization": f"Bearer {_token()}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.load(res)
    except urllib.error.HTTPError as e:
        raise HaikuError(e.code, json.load(e)["error"]) from None
