"""N2: a NO SIGNAL JPEG rendered in memory (pure python, no image library, never written to disk).

Grayscale baseline JPEG made of flat 8x8 blocks (DC coefficient only), so the encoder is tiny. The text is a 5x7 font
drawn at 8 px per font pixel, i.e. one font pixel = one block."""
from __future__ import annotations

from typing import List

W, H = 640, 360
_FONT = {
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    "G": ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    " ": ["00000"] * 7,
}
# standard luminance DC Huffman table (bits per length, values 0..11); AC table has only EOB (code "0", length 1)
_DC_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]
_DC_VALS = list(range(12))


def _dc_codes() -> dict:
    codes, code, k = {}, 0, 0
    for length in range(1, 17):
        for _ in range(_DC_BITS[length - 1]):
            codes[_DC_VALS[k]] = (code, length)
            code += 1
            k += 1
        code <<= 1
    return codes


def _seg(marker: int, payload: bytes) -> bytes:
    return bytes([0xFF, marker]) + (len(payload) + 2).to_bytes(2, "big") + payload


def _block_grid(text: str) -> List[List[int]]:
    bw, bh = W // 8, H // 8
    grid = [[24] * bw for _ in range(bh)]                      # dark grey background
    cols = len(text) * 6 - 1
    x0, y0 = (bw - cols) // 2, (bh - 7) // 2
    for ci, ch in enumerate(text):
        for r, row in enumerate(_FONT[ch]):
            for c, bit in enumerate(row):
                if bit == "1":
                    grid[y0 + r][x0 + ci * 6 + c] = 235
    return grid


def render(text: str = "NO SIGNAL") -> bytes:
    codes = _dc_codes()
    bits, nbits, out = 0, 0, bytearray()

    def put(value: int, length: int) -> None:
        nonlocal bits, nbits
        bits = (bits << length) | value
        nbits += length
        while nbits >= 8:
            b = (bits >> (nbits - 8)) & 0xFF
            out.append(b)
            if b == 0xFF:
                out.append(0)
            nbits -= 8
        bits &= (1 << nbits) - 1

    prev = 0
    for row in _block_grid(text):
        for px in row:
            dc = px - 128                                      # quant step 8: DC = 8*(px-128)/8
            diff, prev = dc - prev, dc
            size = abs(diff).bit_length()
            code, length = codes[size]
            put(code, length)
            if size:
                put(diff if diff > 0 else diff + (1 << size) - 1, size)
            put(0, 1)                                          # AC end-of-block
    if nbits:
        put((1 << (8 - nbits)) - 1, 8 - nbits)
    sof = bytes([8]) + H.to_bytes(2, "big") + W.to_bytes(2, "big") + bytes([1, 1, 0x11, 0])
    dht_dc = bytes([0x00]) + bytes(_DC_BITS) + bytes(_DC_VALS)
    dht_ac = bytes([0x10]) + bytes([1] + [0] * 15) + bytes([0])
    return (b"\xff\xd8" + _seg(0xDB, bytes([0]) + bytes([8] * 64)) + _seg(0xC0, sof) + _seg(0xC4, dht_dc) +
            _seg(0xC4, dht_ac) + _seg(0xDA, bytes([1, 1, 0x00, 0, 63, 0])) + bytes(out) + b"\xff\xd9")


NO_SIGNAL_JPEG = render()
