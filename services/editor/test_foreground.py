from __future__ import annotations

import io
import unittest

from PIL import Image

from services.editor.foreground import composite_locked_product


def _png(color: tuple[int, int, int], size: tuple[int, int] = (32, 32)) -> bytes:
    output = io.BytesIO()
    Image.new("RGB", size, color).save(output, format="PNG")
    return output.getvalue()


class ForegroundCompositeTest(unittest.TestCase):
    def test_masked_source_pixels_replace_generated_pixels(self) -> None:
        mask = Image.new("L", (32, 32), 0)
        for x in range(8, 24):
            for y in range(8, 24):
                mask.putpixel((x, y), 255)
        mask_output = io.BytesIO()
        mask.save(mask_output, format="PNG")

        result = composite_locked_product(
            _png((220, 30, 20)),
            _png((20, 40, 220)),
            mask_output.getvalue(),
        )

        with Image.open(io.BytesIO(result)) as image:
            self.assertEqual(image.getpixel((16, 16)), (220, 30, 20))
            self.assertEqual(image.getpixel((0, 0)), (20, 40, 220))


if __name__ == "__main__":
    unittest.main()
