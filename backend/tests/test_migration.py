import hashlib
import json
import sqlite3
import zipfile

import pytest

from app import backup, db
from conftest import doc_text
from scenario import full_scenario


@pytest.mark.parametrize("version", [1, 2, 3, 4, 5])
def test_older_backup_restores_then_migrates_without_replacing_ids(tmp_path, make_api, version):
    api = make_api()
    old = tmp_path / "old"
    old.mkdir()
    source = db.connect(api.c.app.state.data_dir)
    full_scenario(api)
    before = db.dump_tables(source)
    target = sqlite3.connect(old / db.DB_NAME)
    source.backup(target)
    source.close()
    exclude = {"pdf_copies"}
    before["pdf_copies"] = []
    if version < 3:
        exclude.add("discussion_archives")
    if version == 1:
        exclude.update(("reading_states", "vocabulary", "translations"))
    for table in exclude:
        target.execute(f"DROP TABLE {table}")
    if version < 5:
        target.execute("DROP INDEX idx_one_pdf_per_paper")
    if version < 4:
        target.execute("DROP INDEX idx_card_paper")
        target.execute("ALTER TABLE cards DROP COLUMN paper_id")
    if version == 1:
        target.execute("DROP TRIGGER latest_revision_in_card")
        target.execute("ALTER TABLE cards DROP COLUMN status")
        target.execute("ALTER TABLE cards DROP COLUMN updated_at")
        target.execute("ALTER TABLE card_sources DROP COLUMN link_kind")
        target.execute("ALTER TABLE card_edges DROP COLUMN origin_revision_id")
    target.execute("UPDATE meta SET value=? WHERE key='schema_version'", (str(version),))
    target.commit()
    target.close()

    archive = tmp_path / f"v{version}.zip"
    original = api.c.app.state.data_dir
    sources = {db.DB_NAME: old / db.DB_NAME}
    sources.update({v["file_path"]: original / v["file_path"] for v in before["paper_versions"]})
    files = {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in sources.items()}
    counts = {table: len(items) for table, items in before.items() if table not in exclude}
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("manifest.json", json.dumps({"format": backup.FORMAT, "schema_version": version,
                                               "files": files, "counts": counts}))
        for name, file in sources.items():
            z.write(file, name)
    restored = tmp_path / "restored"
    backup.restore_archive(archive, restored)
    db.init_db(restored)
    db.init_db(restored)
    conn = db.connect(restored)
    assert conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0] == str(db.SCHEMA_VERSION)
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    after = db.dump_tables(conn)
    if version == 1:
        assert all(source["link_kind"] == "created" for source in after["card_sources"])
        # v1 records did not encode whether a source originally created its card.
        assert all(card["updated_at"] == card["created_at"] and card["status"] == "permanent" for card in after["cards"])
        for snapshot in (after, before):
            for card in snapshot["cards"]:
                del card["updated_at"], card["status"]
            for source in snapshot["card_sources"]:
                del source["link_kind"]
    assert after == before
    assert all((restored / key).read_bytes() == file.read_bytes()
               for key, file in sources.items() if key != db.DB_NAME)


def test_migration_splits_pdfs_without_moving_existing_anchors(make_api, data_dir):
    api = make_api()
    first = api.import_pdf("dino_v1")
    second = api.import_pdf("dino_v2")
    vid = second["version"]["id"]
    text = doc_text("dino_v2")
    api.parse(vid, text)
    card = api.post("/api/cards", {"title": "來源", "anchor": api.anchor_payload(vid, text, "momentum")})
    conn = db.connect(data_dir)
    with conn:
        conn.execute("DROP TABLE pdf_copies")
        conn.execute("DROP INDEX idx_one_pdf_per_paper")
        conn.execute("UPDATE meta SET value='4' WHERE key='schema_version'")
        conn.execute("UPDATE paper_versions SET paper_id=?, label='v2' WHERE id=?", (first["paper"]["id"], vid))
        conn.execute("DELETE FROM papers WHERE id=?", (second["paper"]["id"],))
    conn.close()

    migrated = make_api()
    papers = migrated.get("/api/papers")
    assert len(papers) == 2 and all(len(paper["versions"]) == 1 for paper in papers)
    assert papers[0]["id"] == first["paper"]["id"]
    migrated_source = migrated.get(f"/api/cards/{card['id']}")["sources"][0]
    assert migrated_source["anchor_id"] == card["sources"][0]["anchor_id"]
    assert migrated_source["version_id"] == vid
    assert migrated_source["paper_id"] == papers[1]["id"]
    assert migrated.c.get(f"/api/versions/{vid}/file").status_code == 200
