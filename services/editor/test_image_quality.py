from __future__ import annotations

import io
import unittest

from PIL import Image

from services.editor.image_quality import score_generated_image


def _image_bytes(color: tuple[int, int, int]) -> bytes:
    output = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(output, format="PNG")
    return output.getvalue()


class ImageQualityTest(unittest.TestCase):
    def test_identical_image_scores_as_pass(self) -> None:
        image = _image_bytes((220, 60, 45))

        result = score_generated_image(image, image)

        self.assertEqual(result.overall, 100)
        self.assertEqual(result.product_similarity, 100)
        self.assertEqual(result.color_consistency, 100)
        self.assertEqual(result.visual_change, 0)
        self.assertEqual(result.decision, "pass")

    def test_text_recall_is_reported_when_ocr_text_is_supplied(self) -> None:
        result = score_generated_image(
            _image_bytes((30, 30, 30)),
            _image_bytes((50, 50, 50)),
            source_texts=["500ml", "加厚"],
            output_texts=["500ml"],
        )

        self.assertEqual(result.text_accuracy, 50)
        self.assertTrue(any("文案" in note for note in result.notes))


if __name__ == "__main__":
    unittest.main()
