#!/usr/bin/env python3
"""Check that every Android layout view has layout_width and layout_height.

Android's LayoutInflater throws InflateException / UnsupportedOperationException
("You must supply a layout_height attribute.") when a required LayoutParams
dimension is missing, which crashes the Activity on open. Styles can supply
layout_width/layout_height, so this script resolves app styles (including
parents) before reporting missing attributes.

Usage: python3 scripts/check-android-layouts.py
"""
import glob
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

AND = "{http://schemas.android.com/apk/res/android}"
ROOT = Path(__file__).resolve().parent.parent / "android/app/src/main"
VALUES = ROOT / "res/values"
LAYOUTS = ROOT / "res/layout"

FAIL_ONLY_IF_NO_LAYOUTS = False


def load_styles():
    styles = {}
    for path in sorted(glob.glob(str(VALUES / "*.xml"))):
        try:
            root = ET.parse(path).getroot()
        except ET.ParseError as exc:
            print(f"FAIL parse {path}: {exc}")
            sys.exit(2)
        for style in root.findall("style"):
            name = style.get("name")
            if not name:
                continue
            props = set()
            for item in style.findall("item"):
                item_name = item.get("name", "")
                if item_name.startswith("android:"):
                    props.add(item_name.split(":", 1)[1])
            styles[name] = (style.get("parent"), props)
    return styles


def style_props(name, styles, seen=None):
    if not name:
        return set()
    if seen is None:
        seen = set()
    if name in seen or name not in styles:
        return set()
    seen.add(name)
    parent, props = styles[name]
    parent_name = parent[7:] if parent and parent.startswith("@style/") else None
    return props | style_props(parent_name, styles, seen)


def main():
    files = sorted(glob.glob(str(LAYOUTS / "*.xml")))
    if not files:
        print(f"FAIL: no layout files under {LAYOUTS}")
        return 2
    styles = load_styles()
    errors = []
    for path in files:
        try:
            root = ET.parse(path).getroot()
        except ET.ParseError as exc:
            errors.append((path, "parse error", str(exc)))
            continue
        for el in root.iter():
            tag = el.tag.split("}")[-1]
            if tag in ("merge", "requestFocus", "tag"):
                continue
            style_attr = el.attrib.get("style", "")
            style_name = style_attr[7:] if style_attr.startswith("@style/") else None
            supplied = style_props(style_name, styles) if style_name else set()
            node = el.attrib.get(AND + "id") or tag
            for dim in ("layout_width", "layout_height"):
                if el.attrib.get(AND + dim) is None and dim not in supplied:
                    errors.append((path, node, f"missing {dim}"))
    if errors:
        for path, node, problem in errors:
            print(f"FAIL {Path(path).relative_to(ROOT)} {node}: {problem}")
        print(f"\nSUMMARY: {len(errors)} missing layout dimension(s)")
        return 1
    print(f"OK: {len(files)} layouts, all views supply layout_width/layout_height")
    return 0


if __name__ == "__main__":
    sys.exit(main())
