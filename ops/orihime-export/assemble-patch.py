"""Assemble a verified, three-file OCI delta without changing runtime configuration."""
import argparse
import copy
import datetime
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--artifact", required=True, type=Path)
    parser.add_argument("--base-manifest", required=True, type=Path)
    parser.add_argument("--base-config", required=True, type=Path)
    parser.add_argument("--source", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-f0-9]{40}", args.source):
        raise ValueError("Invalid source revision")
    root = args.artifact.resolve()
    artifact = json.loads((root / "patch-artifact.json").read_text(encoding="utf-8"))
    expected = json.loads((Path(__file__).parent / "modules.json").read_text(encoding="utf-8"))
    if artifact["source"] != args.source or (root / "source-commit.txt").read_text().strip() != args.source:
        raise ValueError("Artifact source mismatch")
    if sorted(row["path"] for row in artifact["modules"]) != sorted(expected) or len(expected) != 3:
        raise ValueError("Artifact module allowlist mismatch")
    if sha256((root / "runtime-proof.mjs").read_bytes()) != artifact["runtimeProofSha256"]:
        raise ValueError("Runtime proof checksum mismatch")
    manifest = json.loads(args.base_manifest.read_text(encoding="utf-8"))
    original_bytes = args.base_config.read_bytes()
    if manifest["config"]["digest"] != "sha256:" + sha256(original_bytes):
        raise ValueError("Baseline config does not match pinned manifest")
    original = json.loads(original_bytes)
    if original["architecture"] != "arm64" or original["os"] != "linux" or str(original["config"]["User"]).split(":")[0] != "65532":
        raise ValueError("Unexpected baseline runtime identity")
    if len(original["rootfs"]["diff_ids"]) != len(manifest["layers"]):
        raise ValueError("Invalid baseline layer lineage")
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for row in sorted(artifact["modules"], key=lambda value: value["path"]):
            source = (root / row["path"]).resolve()
            if not source.is_relative_to(root) or not source.is_file():
                raise ValueError("Module escapes artifact directory")
            content = source.read_bytes()
            if sha256(content) != row["sha256"]:
                raise ValueError("Compiled module checksum mismatch")
            entry = tarfile.TarInfo("app/" + row["path"])
            entry.size, entry.uid, entry.gid, entry.mode, entry.mtime = len(content), 65532, 65532, 0o644, 0
            archive.addfile(entry, io.BytesIO(content))
    tar_bytes = buffer.getvalue()
    with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:") as archive:
        entries = archive.getmembers()
        if sorted(entry.name for entry in entries) != sorted("app/" + value for value in expected):
            raise ValueError("Delta layer has unexpected entries")
        if any(not entry.isfile() or entry.uid != 65532 or entry.gid != 65532 or entry.mode != 0o644 for entry in entries):
            raise ValueError("Invalid delta layer file identity")
    layer_bytes = gzip.compress(tar_bytes, mtime=0)
    created = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    config = copy.deepcopy(original)
    config["created"] = created
    config["config"].setdefault("Labels", {})["org.opencontainers.image.revision"] = args.source
    config["rootfs"]["diff_ids"].append("sha256:" + sha256(tar_bytes))
    config.setdefault("history", []).append({"created": created, "created_by": "verified Orihime export patch " + args.source})
    compare = copy.deepcopy(config)
    for key in ("created", "rootfs", "history"):
        if key in original:
            compare[key] = original[key]
        else:
            compare.pop(key, None)
    if "Labels" in original["config"]:
        compare["config"]["Labels"] = original["config"]["Labels"]
    else:
        compare["config"].pop("Labels", None)
    if compare != original:
        raise ValueError("Runtime configuration changed outside allowed provenance fields")
    config_bytes = json_bytes(config)
    candidate = copy.deepcopy(manifest)
    candidate.pop("subject", None)
    candidate["config"] = {"mediaType": manifest["config"]["mediaType"], "digest": "sha256:" + sha256(config_bytes), "size": len(config_bytes)}
    candidate["layers"].append({"mediaType": "application/vnd.oci.image.layer.v1.tar+gzip", "digest": "sha256:" + sha256(layer_bytes), "size": len(layer_bytes)})
    manifest_bytes = json_bytes(candidate)
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    (output / "layer.tar.gz").write_bytes(layer_bytes)
    (output / "config.json").write_bytes(config_bytes)
    (output / "manifest.json").write_bytes(manifest_bytes)
    receipt = {"source": args.source, "architecture": "arm64", "moduleCount": 3, "runtimeConfigurationPreserved": True,
               "manifestDigest": "sha256:" + sha256(manifest_bytes), "configDigest": "sha256:" + sha256(config_bytes),
               "layerDigest": "sha256:" + sha256(layer_bytes), "modules": artifact["modules"]}
    (output / "receipt.json").write_text(json.dumps(receipt, indent=2), encoding="utf-8")
    print(json.dumps(receipt))


if __name__ == "__main__":
    main()
