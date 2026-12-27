"""Tests for the Fontura Phase 2 Python sidecar CLI."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Dict, Iterable, List

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

SIDECAR_SCRIPT = Path(__file__).resolve().parent.parent / "fontura_sidecar.py"


def _run_sidecar(*args: str) -> Dict[str, object]:
    proc = subprocess.run(
        [sys.executable, str(SIDECAR_SCRIPT), *args],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"Sidecar failed ({proc.returncode}): stdout={proc.stdout!r} stderr={proc.stderr!r}"
    lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    assert lines, "Sidecar produced empty stdout"
    data = json.loads(lines[-1])
    assert isinstance(data, dict)
    return data


def _glyph_name(codepoint: int) -> str:
    return f"uni{codepoint:04X}" if codepoint <= 0xFFFF else f"u{codepoint:05X}"


def _draw_rect(pen: object, x0: int, y0: int, x1: int, y1: int, clockwise: bool) -> None:
    pen.moveTo((x0, y0))
    if clockwise:
        pen.lineTo((x0, y1))
        pen.lineTo((x1, y1))
        pen.lineTo((x1, y0))
    else:
        pen.lineTo((x1, y0))
        pen.lineTo((x1, y1))
        pen.lineTo((x0, y1))
    pen.closePath()


def _build_synthetic_ttf(output_path: Path, family_name: str, codepoints: Iterable[int]) -> Path:
    cp_list = sorted(set(codepoints))
    glyph_order: List[str] = [".notdef", "space"]
    cmap: Dict[int, str] = {0x20: "space"}
    for cp in cp_list:
        gname = _glyph_name(cp)
        if gname not in glyph_order:
            glyph_order.append(gname)
        cmap[cp] = gname

    glyphs: Dict[str, object] = {}
    metrics: Dict[str, tuple[int, int]] = {}
    for gname in glyph_order:
        pen = TTGlyphPen(None)
        if gname == ".notdef":
            _draw_rect(pen, 50, 0, 450, 700, clockwise=True)
            metrics[gname] = (500, 50)
        elif gname == "space":
            metrics[gname] = (300, 0)
        else:
            _draw_rect(pen, 80, 0, 520, 700, clockwise=True)
            metrics[gname] = (600, 80)
        glyphs[gname] = pen.glyph()

    ps_name = f"{family_name.replace(' ', '')}-Regular"
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=800, descent=-200, lineGap=0)
    fb.setupNameTable(
        {
            "familyName": family_name,
            "styleName": "Regular",
            "uniqueFontIdentifier": ps_name,
            "fullName": f"{family_name} Regular",
            "psName": ps_name,
            "version": "Version 1.0",
        }
    )
    fb.setupOS2(
        sTypoAscender=800,
        sTypoDescender=-200,
        sTypoLineGap=0,
        usWinAscent=800,
        usWinDescent=200,
        sxHeight=500,
        sCapHeight=700,
    )
    fb.setupPost(keepGlyphNames=True)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fb.save(str(output_path))
    return output_path


def _build_synthetic_otf(output_path: Path, family_name: str, codepoints: Iterable[int]) -> Path:
    cp_list = sorted(set(codepoints))
    glyph_order: List[str] = [".notdef", "space"]
    cmap: Dict[int, str] = {0x20: "space"}
    for cp in cp_list:
        gname = _glyph_name(cp)
        if gname not in glyph_order:
            glyph_order.append(gname)
        cmap[cp] = gname

    charstrings: Dict[str, object] = {}
    metrics: Dict[str, tuple[int, int]] = {}
    for gname in glyph_order:
        if gname == ".notdef":
            pen = T2CharStringPen(500, None)
            _draw_rect(pen, 50, 0, 450, 700, clockwise=False)
            metrics[gname] = (500, 50)
        elif gname == "space":
            pen = T2CharStringPen(300, None)
            metrics[gname] = (300, 0)
        else:
            pen = T2CharStringPen(600, None)
            _draw_rect(pen, 80, 0, 520, 700, clockwise=False)
            metrics[gname] = (600, 80)
        charstrings[gname] = pen.getCharString()

    ps_name = f"{family_name.replace(' ', '')}-Regular"
    fb = FontBuilder(1000, isTTF=False)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(cmap)
    fb.setupCFF(
        psName=ps_name,
        fontInfo={"FullName": f"{family_name} Regular", "FamilyName": family_name},
        charStringsDict=charstrings,
        privateDict={"defaultWidthX": 0, "nominalWidthX": 0},
    )
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=800, descent=-200, lineGap=0)
    fb.setupNameTable(
        {
            "familyName": family_name,
            "styleName": "Regular",
            "uniqueFontIdentifier": ps_name,
            "fullName": f"{family_name} Regular",
            "psName": ps_name,
            "version": "Version 1.0",
        }
    )
    fb.setupOS2(
        sTypoAscender=800,
        sTypoDescender=-200,
        sTypoLineGap=0,
        usWinAscent=800,
        usWinDescent=200,
        sxHeight=500,
        sCapHeight=700,
    )
    fb.setupPost()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fb.save(str(output_path))
    return output_path


def test_ping() -> None:
    data = _run_sidecar("ping")
    assert data["ok"] is True
    assert data["brotli"] is True
    assert isinstance(data["fontTools"], str) and data["fontTools"]


def test_generate_and_verify_language_fixtures(tmp_path: Path) -> None:
    latin_upper = list(range(ord("A"), ord("Z") + 1))

    # 1. Russian only: A-Z, А-Я (U+0410..U+042F) + Ё (U+0401), NO Є/І/Ї/Ґ
    ru_cps = latin_upper + list(range(0x0410, 0x0430)) + [0x0401]
    # 2. Ukrainian 33 uppercase letters (no Ъ, Ы, Э, Ё; includes Є, І, Ї, Ґ)
    ua_cps = (
        latin_upper
        + list(range(0x0410, 0x042A))
        + [0x042C, 0x042E, 0x042F, 0x0404, 0x0406, 0x0407, 0x0490]
    )
    # 3. Hebrew plain: A-Z, א-ת (U+05D0..U+05EA)
    heb_plain_cps = latin_upper + list(range(0x05D0, 0x05EB))
    # 4. Hebrew + Niqqud + Yiddish digraphs: א-ת + U+05B0..U+05BC + U+05F0..U+05F2
    heb_full_cps = heb_plain_cps + list(range(0x05B0, 0x05BD)) + [0x05F0, 0x05F1, 0x05F2]

    fixture_specs = [
        ("test_ru_only.ttf", "FixtureRuOnly", ru_cps),
        ("test_ua.ttf", "FixtureUA", ua_cps),
        ("test_heb_plain.ttf", "FixtureHebPlain", heb_plain_cps),
        ("test_heb_niqqud_yid.ttf", "FixtureHebFull", heb_full_cps),
    ]

    export_dir_env = os.environ.get("FONTURA_FIXTURE_DIR", "").strip()
    export_dir = Path(export_dir_env) if export_dir_env else None
    if export_dir is not None:
        export_dir.mkdir(parents=True, exist_ok=True)

    for filename, family, cps in fixture_specs:
        target = tmp_path / filename
        _build_synthetic_ttf(target, family, cps)
        with TTFont(str(target)) as font:
            cmap = font.getBestCmap() or {}
            assert "glyf" in font
            for cp in cps:
                assert cp in cmap
        if export_dir is not None:
            _build_synthetic_ttf(export_dir / filename, family, cps)

    with TTFont(str(tmp_path / "test_ru_only.ttf")) as font:
        cmap = font.getBestCmap() or {}
        for ua_only in (0x0404, 0x0406, 0x0407, 0x0490):
            assert ua_only not in cmap

    with TTFont(str(tmp_path / "test_heb_plain.ttf")) as font:
        cmap = font.getBestCmap() or {}
        assert all(cp not in cmap for cp in range(0x05B0, 0x05BD))
        assert all(cp not in cmap for cp in (0x05F0, 0x05F1, 0x05F2))


def test_convert_matrix(tmp_path: Path) -> None:
    latin = list(range(ord("A"), ord("Z") + 1))
    src_otf = _build_synthetic_otf(tmp_path / "Source.otf", "SourceOTF", latin)
    src_ttf = _build_synthetic_ttf(tmp_path / "Source.ttf", "SourceTTF", latin)

    out_woff2 = tmp_path / "out_from_otf.woff2"
    res = _run_sidecar("convert", "--input", str(src_otf), "--format", "woff2", "--output", str(out_woff2))
    assert res["ok"] is True
    assert out_woff2.read_bytes()[:4] == b"wOF2"

    out_otf_roundtrip = tmp_path / "out_from_woff2.otf"
    res = _run_sidecar("convert", "--input", str(out_woff2), "--format", "otf", "--output", str(out_otf_roundtrip))
    assert res["ok"] is True
    with TTFont(str(out_otf_roundtrip)) as font:
        assert "CFF " in font
        assert ord("A") in (font.getBestCmap() or {})

    out_ttf = tmp_path / "out_from_otf.ttf"
    res = _run_sidecar("convert", "--input", str(src_otf), "--format", "ttf", "--output", str(out_ttf))
    assert res["ok"] is True
    with TTFont(str(out_ttf)) as font:
        assert "glyf" in font
        assert "CFF " not in font
        assert ord("A") in (font.getBestCmap() or {})

    out_otf_from_ttf = tmp_path / "out_from_ttf.otf"
    res = _run_sidecar("convert", "--input", str(src_ttf), "--format", "otf", "--output", str(out_otf_from_ttf))
    assert res["ok"] is True
    with TTFont(str(out_otf_from_ttf)) as font:
        assert "CFF " in font
        assert "glyf" not in font
        assert ord("A") in (font.getBestCmap() or {})

    out_woff = tmp_path / "out_from_otf.woff"
    res = _run_sidecar("convert", "--input", str(src_otf), "--format", "woff", "--output", str(out_woff))
    assert res["ok"] is True
    assert out_woff.read_bytes()[:4] == b"wOFF"


def test_svg_glyph_injector_exports_custom_otf(tmp_path: Path) -> None:
    latin = list(range(ord("A"), ord("Z") + 1))
    src_otf = _build_synthetic_otf(tmp_path / "TestFont.otf", "TestFont", latin)
    src_ttf = _build_synthetic_ttf(tmp_path / "TestFontTTF.ttf", "TestFontTTF", latin)

    svg_file = tmp_path / "custom_icon.svg"
    svg_file.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
        '<path d="M10 10 H90 V90 H10 Z"/>'
        "</svg>",
        encoding="utf-8",
    )

    out_otf = tmp_path / "TestFont-Custom.otf"
    res = _run_sidecar(
        "inject-svg",
        "--font",
        str(src_otf),
        "--codepoint",
        "U+E001",
        "--svg",
        str(svg_file),
        "--output",
        str(out_otf),
    )
    assert res["ok"] is True
    assert res["codepointHex"] == "U+E001"
    assert out_otf.exists()
    with TTFont(str(out_otf)) as font:
        assert "CFF " in font
        assert 0xE001 in (font.getBestCmap() or {})

    out_ttf_to_otf = tmp_path / "TestFontTTF-Custom.otf"
    res = _run_sidecar(
        "inject-svg",
        "--font",
        str(src_ttf),
        "--codepoint",
        "0xE001",
        "--svg",
        str(svg_file),
        "--output",
        str(out_ttf_to_otf),
    )
    assert res["ok"] is True
    assert out_ttf_to_otf.exists()
    with TTFont(str(out_ttf_to_otf)) as font:
        assert "CFF " in font
        assert 0xE001 in (font.getBestCmap() or {})

    out_ttf_to_ttf = tmp_path / "TestFontTTF-Custom.ttf"
    res = _run_sidecar(
        "inject-svg",
        "--font",
        str(src_ttf),
        "--codepoint",
        "E001",
        "--svg",
        str(svg_file),
        "--output",
        str(out_ttf_to_ttf),
    )
    assert res["ok"] is True
    assert out_ttf_to_ttf.exists()
    with TTFont(str(out_ttf_to_ttf)) as font:
        assert "glyf" in font
        assert 0xE001 in (font.getBestCmap() or {})
