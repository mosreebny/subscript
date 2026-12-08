"""Create a Firefox submission ZIP from SPD's runtime files."""
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
RUNTIME_FILES = (
    "manifest.json",
    "index.html",
    "settings.html",
    "privacy.html",
    "style.css",
    "app.js",
    "automatic.js",
    "background.js",
    "backup.js",
    "backup-settings.js",
    "backup-zip.js",
    "indexer.js",
    "profile-controls.js",
    "profiles.js",
    "provider-core.js",
    "settings.js",
    "settings-navigation.js",
    "spd-core.js",
    "tag-color.js",
    "thread.js",
)

def main():
    missing = [name for name in RUNTIME_FILES if not (ROOT / name).is_file()]
    if missing:
        raise SystemExit("Missing runtime files: " + ", ".join(missing))

    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    output = ROOT / "dist" / f"subscript-{manifest['version']}.zip"
    output.parent.mkdir(exist_ok=True)
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for name in RUNTIME_FILES:
            archive.write(ROOT / name, arcname=name)
    print(output)

if __name__ == "__main__":
    main()
