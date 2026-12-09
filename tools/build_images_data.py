#!/usr/bin/env python3
"""
images/ フォルダの画像を base64 のデータURIにして images-data.js を作り直します。
file:// で開いたときに「画像で保存」「この画面を保存」が確実に動くようにするためのものです。

使い方（thumbnail-gallery フォルダで）:
  python3 tools/build_images_data.py
"""
import base64
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG_DIR = os.path.join(ROOT, "images")
OUT = os.path.join(ROOT, "images-data.js")
MIME = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif"}


def main():
    lines = [
        "/* 自動生成: サムネ画像を base64 のデータURIとして保持します。",
        "   file:// で開いたとき、スクショ保存（PNG書き出し）で画像を使うためのものです。",
        "   画像を追加・差し替えしたら tools/build_images_data.py を実行して作り直してください。 */",
        "window.IMAGE_DATA = {",
    ]
    count = 0
    for f in sorted(os.listdir(IMG_DIR)):
        ext = os.path.splitext(f)[1].lower()
        if ext not in MIME:
            continue
        with open(os.path.join(IMG_DIR, f), "rb") as fh:
            b = base64.b64encode(fh.read()).decode("ascii")
        lines.append('  %s: "data:%s;base64,%s",' % (json.dumps("images/" + f), MIME[ext], b))
        count += 1
    lines.append("};")
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    print(f"{count} 枚を {OUT} に書き出しました")


if __name__ == "__main__":
    main()
