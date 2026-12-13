"""Reuse the exact compressed entries from the tested Actions build.
The layout contains ZIP headers, alignment and the public APK signatures.
"""
import base64
import hashlib
import json
import sys
import zipfile
import zlib
from pathlib import Path

flavor = sys.argv[1]
data = json.loads(Path(__file__).with_name(flavor + '.json').read_text())
with zipfile.ZipFile(sys.argv[2]) as archive:
    apk = archive.read('android-app/app/build/outputs/apk/phone/release/app-phone-release-unsigned.apk')
if hashlib.sha256(apk).hexdigest() != data['source_sha']:
    raise SystemExit('Unexpected unsigned APK')
layout = zlib.decompress(base64.b64decode(data['layout']))
out = bytearray()
cursor = 0
for gap, offset, length in data['spans']:
    out.extend(layout[cursor:cursor + gap])
    out.extend(apk[offset:offset + length])
    cursor += gap
out.extend(layout[cursor:])
if hashlib.sha256(out).hexdigest() != data['target_sha']:
    raise SystemExit('Signed APK digest mismatch')
Path(data['name']).write_bytes(out)
