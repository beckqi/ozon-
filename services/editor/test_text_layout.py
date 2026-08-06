from __future__ import annotations

import io
import unittest

from PIL import Image, ImageChops

from services.editor.text_layout import render_confirmed_texts


def _blank() -> bytes:
    output = io.BytesIO()
    Image.new("RGB", (512, 512), (235, 235, 235)).save(output, format="PNG")
    return output.getvalue()


class TextLayoutTest(unittest.TestCase):
    def test_empty_copy_keeps_original_bytes(self) -> None:
        image = _blank()
        self.assertEqual(render_confirmed_texts(image, []), image)

    def test_confirmed_copy_changes_the_image(self) -> None:
        original = _blank()
        rendered = render_confirmed_texts(original, ["小辫子双面毛巾", "40×40CM"])

        with (
            Image.open(io.BytesIO(original)) as before,
            Image.open(io.BytesIO(rendered)) as after,
        ):
            difference = ImageChops.difference(
                before.convert("RGB"), after.convert("RGB")
            )
            self.assertIsNotNone(difference.getbbox())


if __name__ == "__main__":
    unittest.main()
