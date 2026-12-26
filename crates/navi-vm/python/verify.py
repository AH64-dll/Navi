import base64
import binascii
import struct
import zlib

W, H = 640, 360
MAX_PNG = 2 * 1024 * 1024
MAX_CHUNK = MAX_PNG
MAX_CHUNKS = 4096
SIG = b"\x89PNG\r\n\x1a\n"


def verify(obj: dict) -> bytes:
    if not isinstance(obj, dict) or obj.get("title") != "Welcome to Navi":
        raise ValueError("evidence")
    s = obj.get("png")
    if not isinstance(s, str) or not s or len(s) > 4 * ((MAX_PNG + 2) // 3):
        raise ValueError("png")
    try:
        png = base64.b64decode(s, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("base64") from None
    if len(png) > MAX_PNG or base64.b64encode(png).decode("ascii") != s:
        raise ValueError("base64")
    if not png.startswith(SIG):
        raise ValueError("signature")
    pos, size = 8, len(png)
    ihdr = idat_seen = idat_closed = ended = False
    idat = bytearray()
    channels = 0
    for _ in range(MAX_CHUNKS):
        if pos >= size:
            break
        if pos + 12 > size:
            raise ValueError("truncated")
        n = int.from_bytes(png[pos : pos + 4], "big")
        typ = png[pos + 4 : pos + 8]
        if n > MAX_CHUNK or pos + 12 + n > size:
            raise ValueError("chunk size")
        if len(typ) != 4 or any(not (65 <= c <= 90 or 97 <= c <= 122) for c in typ):
            raise ValueError("chunk type")
        data = png[pos + 8 : pos + 8 + n]
        if (zlib.crc32(typ + data) & 0xFFFFFFFF) != int.from_bytes(
            png[pos + 8 + n : pos + 12 + n], "big"
        ):
            raise ValueError("CRC")
        pos += 12 + n
        if typ == b"IHDR":
            if ihdr or pos != 33 or n != 13:
                raise ValueError("IHDR")
            w, h, depth, ctype, comp, filt, inter = struct.unpack(">IIBBBBB", data)
            if (
                (w, h) != (W, H)
                or depth != 8
                or ctype not in (2, 6)
                or comp
                or filt
                or inter
            ):
                raise ValueError("IHDR")
            channels = 3 if ctype == 2 else 4
            ihdr = True
        elif typ == b"IDAT":
            if not ihdr or idat_closed:
                raise ValueError("IDAT")
            idat += data
            idat_seen = True
        elif typ == b"IEND":
            if not idat_seen or n != 0 or pos != size:
                raise ValueError("IEND")
            ended = True
            break
        else:
            if 65 <= typ[0] <= 90:
                raise ValueError("critical chunk")
            if idat_seen:
                idat_closed = True
    if not (ihdr and idat_seen and ended):
        raise ValueError("incomplete")
    stride = W * channels
    expected = H * (stride + 1)
    try:
        d = zlib.decompressobj()
        raw = d.decompress(bytes(idat), expected + 1)
    except zlib.error:
        raise ValueError("zlib") from None
    if len(raw) != expected or not d.eof or d.unused_data or d.unconsumed_tail:
        raise ValueError("image data")
    for y in range(H):
        if raw[y * (stride + 1)] > 4:
            raise ValueError("filter")
    return png
