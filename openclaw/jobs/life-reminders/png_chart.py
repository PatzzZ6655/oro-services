#!/usr/bin/env python3
"""Minimal PNG line-chart writer (stdlib only: zlib + struct)."""
from __future__ import annotations

import struct
import zlib
from pathlib import Path


def _chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def write_png(path: Path, pixels: list[list[tuple[int, int, int]]]) -> None:
    height = len(pixels)
    width = len(pixels[0]) if height else 0
    raw = bytearray()
    for row in pixels:
        raw.append(0)
        for r, g, b in row:
            raw.extend((r, g, b))
    data = _chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    data += _chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    data += _chunk(b"IEND", b"")
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + data)


def _put(pixels, x, y, color):
    if 0 <= y < len(pixels) and 0 <= x < len(pixels[y]):
        pixels[y][x] = color


def _line(pixels, x0, y0, x1, y1, color, width=2):
    dx = abs(x1 - x0)
    dy = abs(y1 - y0)
    sx = 1 if x0 < x1 else -1
    sy = 1 if y0 < y1 else -1
    err = dx - dy
    x, y = x0, y0
    while True:
        for ox in range(-width // 2, width // 2 + 1):
            for oy in range(-width // 2, width // 2 + 1):
                _put(pixels, x + ox, y + oy, color)
        if x == x1 and y == y1:
            break
        e2 = 2 * err
        if e2 > -dy:
            err -= dy
            x += sx
        if e2 < dx:
            err += dx
            y += sy


# 5x7 digits and a few symbols for axis labels (very small bitmap font).
_FONT = {
    "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
    "3": ["01110", "10001", "00001", "00110", "00001", "10001", "01110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
    ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
    "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
    "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
    "c": ["00000", "00000", "01110", "10000", "10000", "10000", "01110"],
    "/L": None,
}


LETTERS = {' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'], 'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'], 'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'], 'C': ['01110', '10001', '10000', '10000', '10000', '10001', '01110'], 'D': ['11110', '10001', '10001', '10001', '10001', '10001', '11110'], 'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'], 'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'], 'G': ['01110', '10001', '10000', '10111', '10001', '10001', '01110'], 'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'], 'I': ['01110', '00100', '00100', '00100', '00100', '00100', '01110'], 'J': ['00111', '00010', '00010', '00010', '00010', '10010', '01100'], 'K': ['10001', '10010', '10100', '11000', '10100', '10010', '10001'], 'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'], 'M': ['10001', '11011', '10101', '10101', '10001', '10001', '10001'], 'N': ['10001', '11001', '10101', '10011', '10001', '10001', '10001'], 'O': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'], 'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'], 'Q': ['01110', '10001', '10001', '10001', '10101', '10010', '01101'], 'R': ['11110', '10001', '10001', '11110', '10100', '10010', '10001'], 'S': ['01111', '10000', '10000', '01110', '00001', '00001', '11110'], 'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'], 'U': ['10001', '10001', '10001', '10001', '10001', '10001', '01110'], 'V': ['10001', '10001', '10001', '10001', '10001', '01010', '00100'], 'W': ['10001', '10001', '10001', '10101', '10101', '10101', '01010'], 'X': ['10001', '10001', '01010', '00100', '01010', '10001', '10001'], 'Y': ['10001', '10001', '01010', '00100', '00100', '00100', '00100'], 'Z': ['11111', '00001', '00010', '00100', '01000', '10000', '11111'], ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000']}

_FONT.update({k: v for k, v in LETTERS.items()})

def _text(pixels, x, y, text: str, color, scale=2):
    cx = x
    for ch in text.upper():
        glyph = _FONT.get(ch)
        if glyph is None:
            cx += 6 * scale
            continue
        for gy, row in enumerate(glyph):
            for gx, bit in enumerate(row):
                if bit == "1":
                    for ox in range(scale):
                        for oy in range(scale):
                            _put(pixels, cx + gx * scale + ox, y + gy * scale + oy, color)
        cx += 6 * scale


def sparkline(values: list[float | None]) -> str:
    blocks = "▁▂▃▄▅▆▇█"
    nums = [v for v in values if v is not None]
    if not nums:
        return ""
    lo, hi = min(nums), max(nums)
    span = (hi - lo) or 1.0
    out = []
    for v in values:
        if v is None:
            out.append("·")
        else:
            idx = int(round((v - lo) / span * (len(blocks) - 1)))
            out.append(blocks[idx])
    return "".join(out)


def price_chart(path: Path, points: list[tuple[str, float]], *, title: str, ylabel: str = "c/L") -> None:
    """points: list of (YYYY-MM-DD, cents_per_litre)."""
    width, height = 900, 480
    bg, grid, axis, line, ink = (250, 250, 248), (230, 230, 226), (80, 80, 80), (20, 90, 180), (40, 40, 40)
    pixels = [[bg for _ in range(width)] for _ in range(height)]
    left, right, top, bottom = 70, width - 20, 50, height - 50
    values = [p[1] for p in points]
    if not values:
        write_png(path, pixels)
        return
    lo = min(values) - 2
    hi = max(values) + 2
    if hi <= lo:
        hi = lo + 1
    # grid + axes
    for i in range(5):
        y = top + int((bottom - top) * i / 4)
        _line(pixels, left, y, right, y, grid, width=1)
        price = hi - (hi - lo) * i / 4
        _text(pixels, 8, y - 7, f"{price:.0f}", ink, scale=2)
    _line(pixels, left, top, left, bottom, axis, width=2)
    _line(pixels, left, bottom, right, bottom, axis, width=2)
    coords = []
    n = len(points)
    for i, (_d, v) in enumerate(points):
        x = left if n == 1 else left + int((right - left) * i / (n - 1))
        y = bottom - int((bottom - top) * (v - lo) / (hi - lo))
        coords.append((x, y))
    for (x0, y0), (x1, y1) in zip(coords, coords[1:]):
        _line(pixels, x0, y0, x1, y1, line, width=3)
    for x, y in coords:
        for ox in range(-3, 4):
            for oy in range(-3, 4):
                if ox * ox + oy * oy <= 9:
                    _put(pixels, x + ox, y + oy, line)
    # x labels: first, mid, last
    labels_idx = sorted({0, (n - 1) // 2, n - 1}) if n else []
    for i in labels_idx:
        d, _v = points[i]
        label = d[5:].replace("-", "/")  # MM/DD
        label_w = 6 * 2 * len(label)
        x = min(max(left, coords[i][0] - label_w // 2), width - label_w - 8)
        _text(pixels, x, bottom + 10, label, ink, scale=2)
    _text(pixels, left, 16, title[:48], ink, scale=2)
    _text(pixels, 8, 16, ylabel, ink, scale=2)
    path.parent.mkdir(parents=True, exist_ok=True)
    write_png(path, pixels)
