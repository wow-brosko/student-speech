#!/usr/bin/env python3
"""Verify pinned upstream assets and assemble a versioned static preview."""

import argparse
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path
from urllib.parse import urlsplit


APP_FILES = (
    "index.html",
    "style.css",
    "app.mjs",
    "diagnostics.mjs",
    "engine.mjs",
    "asr-worker.js",
    "microphone-worklet.js",
    "source.html",
    "assets.json",
    "embed.html",
    "embed.mjs",
    "embed-parents.json",
    "benchmark.mjs",
    "benchmark.pcm",
    "provenance.md",
    "embedding.md",
    "silero-vad-LICENSE",
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path, help="directory holding the four pinned upstream assets")
    parser.add_argument("output", type=Path, help="new directory outside the source checkout")
    parser.add_argument("--source-commit", required=True, help="full Student Speech source commit SHA")
    parser.add_argument("--wasm-artifact", type=Path, help="verified CI artifact directory for this source commit")
    parser.add_argument("--embed-parent", action="append", default=[], help="permitted exact HTTPS parent origin")
    args = parser.parse_args()
    for origin in args.embed_parent:
        try:
            part = urlsplit(origin)
            if (part.scheme != "https" or not part.hostname or part.username is not None
                    or origin != f"https://{part.netloc}" or "*" in part.netloc):
                raise ValueError
        except ValueError:
            parser.error("--embed-parent must be an exact HTTPS origin")
    if not re.fullmatch(r"[a-f0-9]{40}", args.source_commit):
        parser.error("--source-commit must be a full lowercase Git SHA")
    source = Path(__file__).resolve().parent
    revision = subprocess.check_output(
        ["git", "-C", str(source), "rev-parse", "HEAD"], text=True
    ).strip()
    if args.source_commit != revision:
        parser.error("the source checkout does not match --source-commit")
    modified = subprocess.check_output(
        ["git", "-C", str(source.parent), "status", "--porcelain", "--untracked-files=all", "--", "student", "LICENSE"],
        text=True,
    )
    if modified:
        parser.error("commit the preview source and license before assembling it")
    output = args.output.resolve()
    if output.is_relative_to(source.parent):
        parser.error("the output directory must be outside the source checkout")

    manifest = json.loads((source / "assets.json").read_text(encoding="utf-8"))
    wasm_path = "web/tinyasr.wasm"
    relaxed_path = "web/tinyasr-relaxed.wasm"
    receipt = None
    if args.wasm_artifact:
        receipt = json.loads((args.wasm_artifact / "wasm-build.json").read_text(encoding="utf-8"))
        if (receipt.get("source_commit") != revision or not re.fullmatch(r"[a-f0-9]{64}", receipt.get("sha256", ""))
                or type(receipt.get("build_run_id")) is not int or receipt["build_run_id"] <= 0):
            parser.error("WASM receipt is invalid or belongs to a different source commit")
        manifest["files"][wasm_path] = receipt["sha256"]
        if "relaxed_sha256" in receipt:
            if not re.fullmatch(r"[a-f0-9]{64}", receipt["relaxed_sha256"]):
                parser.error("Relaxed SIMD WASM receipt is invalid")
            manifest["files"][relaxed_path] = receipt["relaxed_sha256"]
    assets = {}
    for upstream_path, expected in manifest["files"].items():
        name = {wasm_path: "student-speech.wasm", relaxed_path: "student-speech-relaxed.wasm"}.get(upstream_path)
        file = args.wasm_artifact / name if args.wasm_artifact and name else args.assets / Path(upstream_path).name
        with file.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest != expected:
            parser.error(f"unexpected SHA-256 for {file.name}")
        assets[Path(upstream_path).name] = file

    output.mkdir()
    (output / "assets").mkdir()
    for name in APP_FILES:
        shutil.copyfile(source / name, output / name)
    shutil.copyfile(source.parent / "LICENSE", output / "LICENSE")
    for name, file in assets.items():
        shutil.copyfile(file, output / "assets" / name)
    if receipt is not None:
        (output / "assets.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        (output / "wasm-build.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    if args.embed_parent:
        (output / "embed-parents.json").write_text(json.dumps(args.embed_parent) + "\n", encoding="utf-8")
    source_page = output / "source.html"
    source_page.write_text(source_page.read_text(encoding="utf-8").replace(
        'href="https://github.com/wow-brosko/student-speech"',
        f'href="https://github.com/wow-brosko/student-speech/tree/{revision}"',
    ), encoding="utf-8")
    checksums = []
    for path in sorted(p for p in output.rglob("*") if p.is_file()):
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        checksums.append(f"{digest}  {path.relative_to(output).as_posix()}")
    (output / "SHA256SUMS").write_text("\n".join(checksums) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
