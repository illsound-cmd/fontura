#!/usr/bin/env python3
"""Fontura Phase 2 Python sidecar CLI.

Provides JSON-over-stdout commands for:
  - ping
  - convert (OTF <-> TTF <-> WOFF <-> WOFF2)
  - inject-svg (SVG path -> Unicode glyph in OTF/TTF)
  - classify-visual (optional Pillow + ONNX Runtime classifier hook)
"""

from __future__ import annotations

import argparse
import copy
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


FONT_CATEGORIES: List[str] = [
    "SansSerif",
    "Serif",
    "SlabSerif",
    "Display",
    "Script",
    "Handwriting",
    "Monospace",
    "Blackletter",
    "Stencil",
    "Ornament",
    "Unknown",
]


def emit_json(payload: Dict[str, Any], exit_code: int = 0) -> int:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return exit_code


def _try_import(module_name: str) -> bool:
    try:
        __import__(module_name)
        return True
    except Exception:
        return False


def _ascii_safe(value: str, fallback: str = "Fontura") -> str:
    cleaned = value.encode("ascii", "ignore").decode("ascii").strip()
    return cleaned if cleaned else fallback


def _sanitize_ps_name(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "", _ascii_safe(value, "FonturaCustom"))
    return cleaned[:63] if cleaned else "FonturaCustom"


def _get_name_record(font: Any, name_id: int, fallback: str) -> str:
    if "name" not in font:
        return fallback
    name_table = font["name"]
    preferred = [
        (3, 1, 0x0409),
        (3, 10, 0x0409),
        (1, 0, 0),
    ]
    for platform_id, enc_id, lang_id in preferred:
        rec = name_table.getName(name_id, platform_id, enc_id, lang_id)
        if rec is not None:
            try:
                text = str(rec.toUnicode()).strip()
                if text:
                    return text
            except Exception:
                continue
    for rec in name_table.names:
        if rec.nameID == name_id:
            try:
                text = str(rec.toUnicode()).strip()
                if text:
                    return text
            except Exception:
                continue
    return fallback


def _get_font_metrics(font: Any) -> Tuple[int, int, int, int]:
    upm = int(font["head"].unitsPerEm) if "head" in font else 1000
    if upm <= 0:
        upm = 1000

    if "hhea" in font:
        ascent = int(font["hhea"].ascent)
        descent = int(font["hhea"].descent)
        line_gap = int(font["hhea"].lineGap)
    elif "OS/2" in font:
        ascent = int(font["OS/2"].sTypoAscender)
        descent = int(font["OS/2"].sTypoDescender)
        line_gap = int(font["OS/2"].sTypoLineGap)
    else:
        ascent = int(round(upm * 0.8))
        descent = int(round(upm * -0.2))
        line_gap = 0

    if ascent <= descent:
        ascent = int(round(upm * 0.8))
        descent = int(round(upm * -0.2))

    return upm, ascent, descent, line_gap


def _copy_head_metadata(src_font: Any, dst_font: Any) -> None:
    if "head" not in src_font or "head" not in dst_font:
        return
    src_head = src_font["head"]
    dst_head = dst_font["head"]
    for attr in ("fontRevision", "flags", "created", "modified", "macStyle", "lowestRecPPEM", "fontDirectionHint"):
        if hasattr(src_head, attr):
            setattr(dst_head, attr, getattr(src_head, attr))
    dst_head.glyphDataFormat = 0


def _convert_cff_to_ttf_manual(font: Any) -> Any:
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.cu2quPen import Cu2QuPen
    from fontTools.pens.recordingPen import DecomposingRecordingPen
    from fontTools.pens.roundingPen import RoundingPen
    from fontTools.pens.ttGlyphPen import TTGlyphPen

    upm, ascent, descent, line_gap = _get_font_metrics(font)
    glyph_order = list(font.getGlyphOrder())
    if ".notdef" not in glyph_order:
        glyph_order.insert(0, ".notdef")

    glyph_set = font.getGlyphSet()
    src_hmtx = font["hmtx"].metrics if "hmtx" in font else {}

    glyf_dict: Dict[str, Any] = {}
    hmtx_dict: Dict[str, Tuple[int, int]] = {}
    default_adv = int(round(upm * 0.5))

    for gname in glyph_order:
        adv, lsb = src_hmtx.get(gname, (default_adv, 0))
        hmtx_dict[gname] = (int(round(adv)), int(round(lsb)))

        tt_pen = TTGlyphPen(None)
        if gname in glyph_set:
            rec_pen = DecomposingRecordingPen(glyph_set)
            glyph_set[gname].draw(rec_pen)
            round_pen = RoundingPen(tt_pen)
            cu_pen = Cu2QuPen(round_pen, max_err=1.0, reverse_direction=True)
            rec_pen.replay(cu_pen)
        glyf_dict[gname] = tt_pen.glyph()

    fb = FontBuilder(upm, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    if "cmap" in font:
        fb.font["cmap"] = copy.deepcopy(font["cmap"])
    else:
        fb.setupCharacterMap({})
    fb.setupGlyf(glyf_dict)
    fb.setupHorizontalMetrics(hmtx_dict)
    fb.setupHorizontalHeader(ascent=ascent, descent=descent, lineGap=line_gap)

    if "name" in font:
        fb.font["name"] = copy.deepcopy(font["name"])
    else:
        fb.setupNameTable(
            {
                "familyName": "Fontura",
                "styleName": "Regular",
                "uniqueFontIdentifier": "Fontura-Regular",
                "fullName": "Fontura Regular",
                "psName": "Fontura-Regular",
                "version": "Version 1.0",
            }
        )

    if "OS/2" in font:
        fb.font["OS/2"] = copy.deepcopy(font["OS/2"])
    else:
        fb.setupOS2(
            sTypoAscender=ascent,
            sTypoDescender=descent,
            sTypoLineGap=line_gap,
            usWinAscent=max(ascent, 0),
            usWinDescent=max(-descent, 0),
        )

    post_kwargs: Dict[str, Any] = {"keepGlyphNames": True}
    if "post" in font:
        src_post = font["post"]
        post_kwargs["italicAngle"] = src_post.italicAngle
        post_kwargs["underlinePosition"] = src_post.underlinePosition
        post_kwargs["underlineThickness"] = src_post.underlineThickness
        post_kwargs["isFixedPitch"] = src_post.isFixedPitch
    fb.setupPost(**post_kwargs)
    _copy_head_metadata(font, fb.font)
    return fb.font


def _convert_cff_to_ttf(font: Any) -> Any:
    font.flavor = None
    if "DSIG" in font:
        del font["DSIG"]
    if "glyf" in font:
        return font

    return _convert_cff_to_ttf_manual(font)


def _convert_ttf_to_otf(font: Any) -> Any:
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.qu2cuPen import Qu2CuPen
    from fontTools.pens.recordingPen import DecomposingRecordingPen
    from fontTools.pens.t2CharStringPen import T2CharStringPen

    font.flavor = None
    if "DSIG" in font:
        del font["DSIG"]
    if "CFF " in font:
        return font

    is_glyf = "glyf" in font
    upm, ascent, descent, line_gap = _get_font_metrics(font)
    glyph_order = list(font.getGlyphOrder())
    if ".notdef" not in glyph_order:
        glyph_order.insert(0, ".notdef")

    glyph_set = font.getGlyphSet()
    src_hmtx = font["hmtx"].metrics if "hmtx" in font else {}
    default_adv = int(round(upm * 0.5))

    charstrings: Dict[str, Any] = {}
    hmtx_dict: Dict[str, Tuple[int, int]] = {}

    for gname in glyph_order:
        adv, lsb = src_hmtx.get(gname, (default_adv, 0))
        adv_int = int(round(adv))
        lsb_int = int(round(lsb))
        hmtx_dict[gname] = (adv_int, lsb_int)

        t2_pen = T2CharStringPen(adv_int, None)
        if gname in glyph_set:
            rec_pen = DecomposingRecordingPen(glyph_set)
            glyph_set[gname].draw(rec_pen)
            qu_pen = Qu2CuPen(t2_pen, max_err=1.0, all_cubic=True, reverse_direction=is_glyf)
            rec_pen.replay(qu_pen)
        charstrings[gname] = t2_pen.getCharString()

    family_name = _get_name_record(font, 1, "Fontura")
    style_name = _get_name_record(font, 2, "Regular")
    full_name = _get_name_record(font, 4, f"{family_name} {style_name}".strip())
    ps_name = _sanitize_ps_name(_get_name_record(font, 6, f"{family_name}-{style_name}"))

    fb = FontBuilder(upm, isTTF=False)
    fb.setupGlyphOrder(glyph_order)
    if "cmap" in font:
        fb.font["cmap"] = copy.deepcopy(font["cmap"])
    else:
        fb.setupCharacterMap({})

    fb.setupCFF(
        psName=ps_name,
        fontInfo={
            "FullName": _ascii_safe(full_name, ps_name),
            "FamilyName": _ascii_safe(family_name, "Fontura"),
        },
        charStringsDict=charstrings,
        privateDict={
            "defaultWidthX": 0,
            "nominalWidthX": 0,
        },
    )
    fb.setupHorizontalMetrics(hmtx_dict)
    fb.setupHorizontalHeader(ascent=ascent, descent=descent, lineGap=line_gap)

    if "name" in font:
        fb.font["name"] = copy.deepcopy(font["name"])
    else:
        fb.setupNameTable(
            {
                "familyName": family_name,
                "styleName": style_name,
                "uniqueFontIdentifier": ps_name,
                "fullName": full_name,
                "psName": ps_name,
                "version": "Version 1.0",
            }
        )

    if "OS/2" in font:
        fb.font["OS/2"] = copy.deepcopy(font["OS/2"])
    else:
        fb.setupOS2(
            sTypoAscender=ascent,
            sTypoDescender=descent,
            sTypoLineGap=line_gap,
            usWinAscent=max(ascent, 0),
            usWinDescent=max(-descent, 0),
        )

    post_kwargs: Dict[str, Any] = {}
    if "post" in font:
        src_post = font["post"]
        post_kwargs["italicAngle"] = src_post.italicAngle
        post_kwargs["underlinePosition"] = src_post.underlinePosition
        post_kwargs["underlineThickness"] = src_post.underlineThickness
        post_kwargs["isFixedPitch"] = src_post.isFixedPitch
    fb.setupPost(**post_kwargs)
    _copy_head_metadata(font, fb.font)
    return fb.font


def cmd_ping(_args: argparse.Namespace) -> int:
    import fontTools

    ft_version = getattr(fontTools, "version", getattr(fontTools, "__version__", "unknown"))
    return emit_json(
        {
            "ok": True,
            "fontTools": str(ft_version),
            "brotli": _try_import("brotli"),
            "pillow": _try_import("PIL"),
            "onnxruntime": _try_import("onnxruntime"),
        }
    )


def cmd_convert(args: argparse.Namespace) -> int:
    from fontTools.ttLib import TTFont

    input_path = Path(args.input)
    if not input_path.exists():
        return emit_json({"ok": False, "error": f"Input font not found: {input_path}"}, 1)

    target_format = args.format.strip().lower().lstrip(".")
    if target_format not in {"otf", "ttf", "woff", "woff2"}:
        return emit_json({"ok": False, "error": f"Unsupported target format: {target_format}"}, 1)

    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    font = TTFont(str(input_path))
    try:
        if target_format == "ttf":
            if "CFF " in font or "CFF2" in font:
                font = _convert_cff_to_ttf(font)
            font.flavor = None
        elif target_format == "otf":
            if "glyf" in font or "CFF2" in font:
                font = _convert_ttf_to_otf(font)
            font.flavor = None
        elif target_format == "woff":
            font.flavor = "woff"
        elif target_format == "woff2":
            if not _try_import("brotli"):
                return emit_json({"ok": False, "error": "brotli is required for WOFF2 encoding"}, 1)
            font.flavor = "woff2"

        font.save(str(output_path))
    finally:
        try:
            font.close()
        except Exception:
            pass

    size_bytes = output_path.stat().st_size if output_path.exists() else 0
    return emit_json(
        {
            "ok": True,
            "input": str(input_path),
            "output": str(output_path),
            "format": target_format,
            "bytes": size_bytes,
        }
    )


def _parse_codepoint(raw: str) -> int:
    cleaned = raw.strip()
    if cleaned.upper().startswith("U+"):
        cleaned = cleaned[2:]
    elif cleaned.lower().startswith("0x"):
        cleaned = cleaned[2:]
    cleaned = cleaned.strip()
    if not cleaned:
        raise ValueError("Empty codepoint value")
    cp = int(cleaned, 16)
    if cp < 0 or cp > 0x10FFFF:
        raise ValueError(f"Codepoint out of Unicode range: {raw}")
    return cp


def _parse_svg_number(raw: Optional[str]) -> Optional[float]:
    if not raw:
        return None
    m = re.match(r"^\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)", raw)
    if not m:
        return None
    val = float(m.group(1))
    return val if math.isfinite(val) else None


def _get_svg_viewbox(svg_path: Path, svg_obj: Any, default_upm: int) -> Tuple[float, float, float, float]:
    from fontTools.pens.boundsPen import BoundsPen

    try:
        root = ET.parse(str(svg_path)).getroot()
        view_box = root.attrib.get("viewBox")
        if view_box:
            parts = [p for p in re.split(r"[\s,]+", view_box.strip()) if p]
            if len(parts) == 4:
                vx, vy, vw, vh = (float(p) for p in parts)
                if vw > 0 and vh > 0:
                    return vx, vy, vw, vh
        w = _parse_svg_number(root.attrib.get("width"))
        h = _parse_svg_number(root.attrib.get("height"))
        if w and h and w > 0 and h > 0:
            return 0.0, 0.0, w, h
    except Exception:
        pass

    bounds_pen = BoundsPen(None)
    svg_obj.draw(bounds_pen)
    if bounds_pen.bounds is not None:
        xmin, ymin, xmax, ymax = bounds_pen.bounds
        bw = xmax - xmin
        bh = ymax - ymin
        if bw > 0 and bh > 0:
            return xmin, ymin, bw, bh

    return 0.0, 0.0, float(default_upm), float(default_upm)


def _update_cmap_codepoint(font: Any, codepoint: int, glyph_name: str) -> None:
    from fontTools.ttLib.tables._c_m_a_p import CmapSubtable

    if "cmap" not in font:
        from fontTools.ttLib import newTable

        font["cmap"] = newTable("cmap")
        font["cmap"].tableVersion = 0
        font["cmap"].tables = []

    cmap_table = font["cmap"]
    has_fmt4 = False
    has_fmt12 = False

    for sub in cmap_table.tables:
        if not sub.isUnicode():
            continue
        if sub.format == 4:
            has_fmt4 = True
            if codepoint <= 0xFFFF:
                sub.cmap[codepoint] = glyph_name
        elif sub.format == 12:
            has_fmt12 = True
            sub.cmap[codepoint] = glyph_name
        elif sub.format == 6 and codepoint <= 0xFFFF:
            sub.cmap[codepoint] = glyph_name
        elif sub.format == 0 and codepoint <= 0xFF:
            sub.cmap[codepoint] = glyph_name
        elif sub.format == 13:
            sub.cmap[codepoint] = glyph_name

    if codepoint <= 0xFFFF and not has_fmt4:
        existing = font.getBestCmap() or {}
        bmp_map = {cp: gn for cp, gn in existing.items() if cp <= 0xFFFF}
        bmp_map[codepoint] = glyph_name
        sub4 = CmapSubtable.newSubtable(4)
        sub4.platformID = 3
        sub4.platEncID = 1
        sub4.language = 0
        sub4.cmap = bmp_map
        cmap_table.tables.append(sub4)

    if codepoint > 0xFFFF and not has_fmt12:
        existing = font.getBestCmap() or {}
        full_map = dict(existing)
        full_map[codepoint] = glyph_name
        sub12 = CmapSubtable.newSubtable(12)
        sub12.platformID = 3
        sub12.platEncID = 10
        sub12.language = 0
        sub12.cmap = full_map
        cmap_table.tables.append(sub12)


def cmd_inject_svg(args: argparse.Namespace) -> int:
    from fontTools.pens.boundsPen import BoundsPen
    from fontTools.pens.cu2quPen import Cu2QuPen
    from fontTools.pens.qu2cuPen import Qu2CuPen
    from fontTools.pens.roundingPen import RoundingPen
    from fontTools.pens.t2CharStringPen import T2CharStringPen
    from fontTools.pens.transformPen import TransformPen
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    from fontTools.svgLib.path import SVGPath
    from fontTools.ttLib import TTFont

    font_path = Path(args.font)
    svg_path = Path(args.svg)
    if not font_path.exists():
        return emit_json({"ok": False, "error": f"Font file not found: {font_path}"}, 1)
    if not svg_path.exists():
        return emit_json({"ok": False, "error": f"SVG file not found: {svg_path}"}, 1)

    cp = _parse_codepoint(args.codepoint)
    codepoint_hex = f"U+{cp:04X}"
    glyph_name = f"uni{cp:04X}" if cp <= 0xFFFF else f"u{cp:05X}"

    if not args.output:
        output_path = font_path.parent / f"{font_path.stem}-Custom.otf"
    else:
        raw_out = Path(args.output)
        if raw_out.exists() and raw_out.is_dir():
            output_path = raw_out / f"{font_path.stem}-Custom.otf"
        elif not raw_out.suffix:
            output_path = raw_out / f"{font_path.stem}-Custom.otf"
        else:
            output_path = raw_out

    output_path.parent.mkdir(parents=True, exist_ok=True)
    out_ext = output_path.suffix.lower()

    font = TTFont(str(font_path))
    try:
        font.flavor = None
        if "DSIG" in font:
            del font["DSIG"]

        # Ensure output outline table format matches destination extension.
        if out_ext == ".otf" and "CFF " not in font:
            font = _convert_ttf_to_otf(font)
        elif out_ext == ".ttf" and "glyf" not in font:
            font = _convert_cff_to_ttf(font)

        upm, ascent, descent, _line_gap = _get_font_metrics(font)
        svg_obj = SVGPath(str(svg_path))
        vx, vy, vw, vh = _get_svg_viewbox(svg_path, svg_obj, upm)

        em_height = max(ascent - descent, 1)
        fit_h = min(float(em_height), float(upm) * 0.85)
        if fit_h <= 0:
            fit_h = float(upm) * 0.85

        if args.width is not None and int(args.width) > 0:
            advance_width = int(args.width)
            scale = min(fit_h / vh, (advance_width * 0.9) / vw)
        else:
            scale = fit_h / vh
            advance_width = int(round(max(upm * 0.5, vw * scale + upm * 0.1)))

        x_offset = (advance_width - vw * scale) / 2.0
        y_center = (ascent + descent) / 2.0
        y_top = y_center + (vh * scale) / 2.0
        dx = x_offset - scale * vx
        dy = y_top + scale * vy
        matrix = (scale, 0.0, 0.0, -scale, dx, dy)

        bounds_pen = BoundsPen(None)
        svg_obj.draw(TransformPen(bounds_pen, matrix))
        lsb = int(round(bounds_pen.bounds[0])) if bounds_pen.bounds is not None else 0

        glyph_order = list(font.getGlyphOrder())
        is_new_glyph = glyph_name not in glyph_order
        if is_new_glyph:
            glyph_order.append(glyph_name)
            font.setGlyphOrder(glyph_order)

        if "glyf" in font:
            tt_pen = TTGlyphPen(None)
            round_pen = RoundingPen(tt_pen)
            cu_pen = Cu2QuPen(round_pen, max_err=1.0)
            svg_obj.draw(TransformPen(cu_pen, matrix))
            font["glyf"][glyph_name] = tt_pen.glyph()
        elif "CFF " in font:
            cff_top = font["CFF "].cff.topDictIndex[0]
            t2_pen = T2CharStringPen(advance_width, None)
            qu_pen = Qu2CuPen(t2_pen, max_err=1.0, all_cubic=True)
            svg_obj.draw(TransformPen(qu_pen, matrix))
            cs = t2_pen.getCharString()
            cs.private = cff_top.Private
            char_strings = cff_top.CharStrings
            if getattr(char_strings, "charStringsAreIndexed", False):
                if glyph_name in char_strings.charStrings:
                    idx = char_strings.charStrings[glyph_name]
                    char_strings.charStringsIndex[idx] = cs
                else:
                    if glyph_name not in cff_top.charset:
                        cff_top.charset.append(glyph_name)
                    cs_index = char_strings.charStringsIndex
                    idx = len(cs_index)
                    cs_index.append(cs)
                    char_strings.charStrings[glyph_name] = idx
            else:
                if glyph_name not in cff_top.charset:
                    cff_top.charset.append(glyph_name)
                char_strings[glyph_name] = cs
        else:
            return emit_json({"ok": False, "error": "Font has neither glyf nor CFF outline table"}, 1)

        if "hmtx" in font:
            font["hmtx"][glyph_name] = (advance_width, lsb)
        if "maxp" in font:
            font["maxp"].numGlyphs = len(glyph_order)

        _update_cmap_codepoint(font, cp, glyph_name)

        if out_ext == ".woff":
            font.flavor = "woff"
        elif out_ext == ".woff2":
            if not _try_import("brotli"):
                return emit_json({"ok": False, "error": "brotli is required for WOFF2 encoding"}, 1)
            font.flavor = "woff2"
        else:
            font.flavor = None

        font.save(str(output_path))
    finally:
        try:
            font.close()
        except Exception:
            pass

    return emit_json(
        {
            "ok": True,
            "output": str(output_path),
            "codepointHex": codepoint_hex,
            "glyphName": glyph_name,
            "message": f"Injected {svg_path.name} as {glyph_name} ({codepoint_hex}) into {output_path.name}.",
        }
    )


def _render_specimen_image(font_path: Path, width: int = 256, height: int = 128) -> Any:
    from PIL import Image, ImageDraw, ImageFont

    canvas = Image.new("L", (width, height), color=255)
    draw = ImageDraw.Draw(canvas)
    img_font = ImageFont.truetype(str(font_path), 96)
    text = "HgA"
    bbox = draw.textbbox((0, 0), text, font=img_font)
    text_w = bbox[2] - bbox[0]
    text_h = bbox[3] - bbox[1]
    x = (width - text_w) / 2.0 - bbox[0]
    y = (height - text_h) / 2.0 - bbox[1]
    draw.text((x, y), text, fill=0, font=img_font)
    return canvas


def cmd_classify_visual(args: argparse.Namespace) -> int:
    font_path = Path(args.font)
    if not font_path.exists():
        return emit_json({"ok": False, "error": f"Font file not found: {font_path}"}, 1)

    model_raw = (args.model or "").strip()
    if not model_raw or not Path(model_raw).is_file():
        return emit_json(
            {
                "ok": True,
                "status": "model_not_configured",
                "category": None,
                "confidence": None,
                "message": "No local ONNX visual classifier model configured.",
            }
        )

    image = _render_specimen_image(font_path, 256, 128)

    try:
        import onnxruntime as ort  # type: ignore[import-not-found]
    except ImportError:
        return emit_json(
            {
                "ok": True,
                "status": "runtime_unavailable",
                "category": None,
                "confidence": None,
                "message": "onnxruntime not installed in sidecar environment.",
            }
        )

    try:
        import numpy as np  # type: ignore[import-not-found]
    except ImportError:
        return emit_json(
            {
                "ok": True,
                "status": "runtime_unavailable",
                "category": None,
                "confidence": None,
                "message": "numpy not installed in sidecar environment.",
            }
        )

    session = ort.InferenceSession(model_raw)
    input_meta = session.get_inputs()[0]
    shape = input_meta.shape

    arr = np.asarray(image, dtype=np.float32) / 255.0  # (128, 256)
    if len(shape) == 4:
        # Adapt NCHW vs NHWC layouts cleanly.
        if shape[1] in (1, 3):
            target_c = int(shape[1]) if isinstance(shape[1], int) else 1
            target_h = int(shape[2]) if isinstance(shape[2], int) and shape[2] > 0 else 128
            target_w = int(shape[3]) if isinstance(shape[3], int) and shape[3] > 0 else 256
            if (target_w, target_h) != (256, 128):
                image = image.resize((target_w, target_h))
                arr = np.asarray(image, dtype=np.float32) / 255.0
            tensor = np.repeat(arr[None, None, :, :], target_c, axis=1)
        else:
            target_h = int(shape[1]) if isinstance(shape[1], int) and shape[1] > 0 else 128
            target_w = int(shape[2]) if isinstance(shape[2], int) and shape[2] > 0 else 256
            target_c = int(shape[3]) if isinstance(shape[3], int) else 1
            if (target_w, target_h) != (256, 128):
                image = image.resize((target_w, target_h))
                arr = np.asarray(image, dtype=np.float32) / 255.0
            tensor = np.repeat(arr[None, :, :, None], target_c, axis=3)
    else:
        tensor = arr[None, :, :]

    outputs = session.run(None, {input_meta.name: tensor.astype(np.float32)})
    logits = np.asarray(outputs[0], dtype=np.float32).reshape(-1)
    if logits.size == 0:
        return emit_json(
            {
                "ok": True,
                "status": "classified",
                "category": "Unknown",
                "confidence": 0.0,
                "message": "ONNX model returned empty logits.",
            }
        )

    shifted = logits - float(np.max(logits))
    exp = np.exp(shifted)
    probs = exp / float(np.sum(exp))
    best_idx = int(np.argmax(probs))
    confidence = float(probs[best_idx])
    category = FONT_CATEGORIES[best_idx] if best_idx < len(FONT_CATEGORIES) else "Unknown"

    return emit_json(
        {
            "ok": True,
            "status": "classified",
            "category": category,
            "confidence": round(confidence, 6),
            "message": f"Visual ONNX model classified font as {category} ({confidence * 100:.1f}%).",
        }
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Fontura Python sidecar CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_ping = sub.add_parser("ping", help="Report sidecar health and library versions")
    p_ping.set_defaults(func=cmd_ping)

    p_convert = sub.add_parser("convert", help="Convert font between OTF, TTF, WOFF, and WOFF2")
    p_convert.add_argument("--input", required=True, help="Path to source font")
    p_convert.add_argument("--format", required=True, help="Target format: otf|ttf|woff|woff2")
    p_convert.add_argument("--output", required=True, help="Output font path")
    p_convert.set_defaults(func=cmd_convert)

    p_inject = sub.add_parser("inject-svg", help="Inject an SVG vector glyph at a Unicode codepoint")
    p_inject.add_argument("--font", required=True, help="Path to source font")
    p_inject.add_argument("--codepoint", required=True, help="Unicode hex codepoint (e.g. U+E001)")
    p_inject.add_argument("--svg", required=True, help="Path to SVG file")
    p_inject.add_argument("--output", required=False, default="", help="Output font path or directory")
    p_inject.add_argument("--width", required=False, type=int, default=None, help="Optional advance width")
    p_inject.set_defaults(func=cmd_inject_svg)

    p_classify = sub.add_parser("classify-visual", help="Classify a rendered font specimen via ONNX")
    p_classify.add_argument("--font", required=True, help="Path to font file")
    p_classify.add_argument("--model", required=False, default="", help="Path to local ONNX model file")
    p_classify.set_defaults(func=cmd_classify_visual)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
        return int(args.func(args))
    except SystemExit as exc:
        code = exc.code if isinstance(exc.code, int) else 1
        return code
    except Exception as exc:
        return emit_json({"ok": False, "error": str(exc)}, 1)


if __name__ == "__main__":
    raise SystemExit(main())
