from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from apps.api.lib import config_io


class ConfigIOTest(unittest.TestCase):
    def test_read_and_write_round_trip_on_current_platform(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "config.yaml"
            path.write_text("version: 1\n", encoding="utf-8")

            content, checksum = config_io.read(path)
            self.assertEqual(content, "version: 1\n")

            next_checksum, status = config_io.write(path, checksum, "version: 2\n")
            self.assertEqual(status, 200)
            self.assertEqual(config_io.read(path), ("version: 2\n", next_checksum))
            self.assertFalse(path.with_suffix(".yaml.lock").exists())

    def test_write_rejects_stale_checksum(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "config.yaml"
            path.write_text("version: 1\n", encoding="utf-8")

            with self.assertRaises(config_io.ConfigChecksumMismatchError):
                config_io.write(path, "stale", "version: 2\n")


if __name__ == "__main__":
    unittest.main()
