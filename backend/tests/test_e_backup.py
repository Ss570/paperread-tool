"""E 備份與還原：匯出後在乾淨資料目錄還原，PDF、來源、卡片、分支、版本、註記與匯出前一致。"""

import hashlib
import io
import json
import zipfile
from pathlib import Path

import pytest

from app import backup, db
from app.cli import main as cli_main
from scenario import full_scenario


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def test_export_restore_roundtrip(make_api, data_dir, tmp_path, capsys):
    api = make_api()
    s = full_scenario(api)
    before = db.dump_tables(db.connect(data_dir))

    r = api.c.get("/api/backup/export")
    assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
    archive = tmp_path / "backup.zip"
    archive.write_bytes(r.content)

    clean = tmp_path / "clean-data"
    assert cli_main(["restore", str(archive), "--data-dir", str(clean)]) == 0
    after = db.dump_tables(db.connect(clean))
    assert after == before
    for v in before["paper_versions"]:
        assert _sha(clean / v["file_path"]) == v["sha256"]

    # 還原後的服務：PDF 可開、卡片／來源／分支／版本／註記一致
    api2 = make_api(path=clean)
    cid = s["card"]["id"]
    c = api2.get(f"/api/cards/{cid}")
    assert len(c["sources"]) == 2 and {x["note"] for x in c["sources"]} == {x["note"] for x in s["card"]["sources"]}
    assert c["latest_published"]["version_no"] == 2
    assert [ch["child_card_id"] for ch in c["children"]] == [s["child"]["id"]]
    assert api2.get(f"/api/cards/{s['grand']['id']}")["parents"][0]["parent_card_id"] == s["child"]["id"]
    for src in c["sources"]:
        f = api2.c.get(f"/api/versions/{src['version_id']}/file")
        assert f.status_code == 200 and f.content.startswith(b"%PDF")


def test_cli_export_and_dump(make_api, data_dir, tmp_path, capsys):
    api = make_api()
    full_scenario(api)
    out = tmp_path / "b.zip"
    assert cli_main(["export", "--data-dir", str(data_dir), str(out)]) == 0
    manifest = json.loads(zipfile.ZipFile(out).read("manifest.json"))
    assert manifest["counts"]["cards"] == 3 and manifest["counts"]["card_revisions"] == 2
    capsys.readouterr()
    assert cli_main(["dump", "--data-dir", str(data_dir)]) == 0
    assert len(json.loads(capsys.readouterr().out)["cards"]) == 3


def test_restore_refuses_non_empty_dir(make_api, data_dir, tmp_path):
    make_api()
    out = tmp_path / "b.zip"
    backup.export_archive(data_dir, out)
    with pytest.raises(backup.RestoreError, match="不是空的"):
        backup.restore_archive(out, data_dir)


def test_restore_rejects_tampered_or_unsafe_archive(make_api, data_dir, tmp_path):
    make_api()
    good = tmp_path / "b.zip"
    backup.export_archive(data_dir, good)
    zin = zipfile.ZipFile(good)
    manifest = json.loads(zin.read("manifest.json"))

    bad = tmp_path / "unsafe.zip"
    m2 = dict(manifest, files={**manifest["files"], "../evil.pdf": "0"})
    with zipfile.ZipFile(bad, "w") as z:
        z.writestr("manifest.json", json.dumps(m2))
    with pytest.raises(backup.RestoreError, match="不安全"):
        backup.restore_archive(bad, tmp_path / "x")

    tampered = tmp_path / "tampered.zip"
    with zipfile.ZipFile(tampered, "w") as z:
        z.writestr("manifest.json", json.dumps(manifest))
        z.writestr(db.DB_NAME, b"garbage")
    with pytest.raises(backup.RestoreError, match="雜湊不符"):
        backup.restore_archive(tampered, tmp_path / "y")
